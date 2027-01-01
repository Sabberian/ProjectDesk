// PDR1: six LF-terminated ASCII lines, then EOF (<= 16 KiB):
// PDR1 / VERIFY|READ / hex(UTF-8 canonical base) / hex(relative path)|- / volumeId|- / rootId|-
// One bounded JSON response; no diagnostics, arguments, inherited capabilities or writes.
// Security references:
// https://learn.microsoft.com/windows-hardware/drivers/ifs/granting-oplocks
// https://learn.microsoft.com/windows-hardware/drivers/ifs/fs-filter-acquire-for-section-synchronization2
#include <windows.h>
#include <winternl.h>
#include <winioctl.h>
#include <io.h>
#include <fcntl.h>
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>
#ifdef PD_READER_FIXTURE
#include <functional>
#endif

namespace {
constexpr size_t MaxBytes = 1048576;
constexpr char Version[] = "pdr-1.0.0";
struct Failure { const char* code; };
[[noreturn]] void fail(const char* code) { throw Failure{code}; }
struct Handle {
    HANDLE value = INVALID_HANDLE_VALUE;
    explicit Handle(HANDLE h = INVALID_HANDLE_VALUE) : value(h) {}
    ~Handle() { if (value != INVALID_HANDLE_VALUE && value != nullptr) CloseHandle(value); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
};
using Owned = std::unique_ptr<Handle>;
Owned own(HANDLE h) {
    if (!h || h == INVALID_HANDLE_VALUE) fail("SOURCE_UNAVAILABLE");
    return std::make_unique<Handle>(h);
}
std::string hex(const void* ptr, size_t n) {
    const auto* b = static_cast<const unsigned char*>(ptr);
    std::string out; out.reserve(n * 2);
    for (size_t i = 0; i < n; ++i) {
        out += "0123456789abcdef"[b[i] >> 4];
        out += "0123456789abcdef"[b[i] & 15];
    }
    return out;
}
std::string unhex(const std::string& s) {
    if (s.empty() || s.size() % 2 || s.size() > 8192) fail("INVALID_ARGUMENT");
    std::string out;
    auto digit = [](char c) -> unsigned {
        if (c >= '0' && c <= '9') return static_cast<unsigned>(c - '0');
        if (c >= 'a' && c <= 'f') return static_cast<unsigned>(c - 'a' + 10);
        fail("INVALID_ARGUMENT");
    };
    for (size_t i = 0; i < s.size(); i += 2)
        out += static_cast<char>((digit(s[i]) << 4) | digit(s[i + 1]));
    return out;
}
std::wstring wide(const std::string& s) {
    if (s.size() > 4096) fail("INVALID_ARGUMENT");
    const int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (!n) fail("INVALID_ARGUMENT");
    std::wstring out(static_cast<size_t>(n), L'\0');
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), static_cast<int>(s.size()), out.data(), n) != n)
        fail("INVALID_ARGUMENT");
    return out;
}
void component(const std::wstring& s) {
    if (s.empty() || s.size() > 255 || s == L"." || s == L".." || s.back() == L'.' || s.back() == L' ')
        fail("UNSAFE_PATH");
    // Deliberately supported subset: printable ASCII names. Unicode base names
    // are refused, not silently normalized. This covers the approved mapping.
    for (wchar_t c : s)
        if (c < 32 || c > 126 || wcschr(L"\\/:<>\"|?*%~", c)) fail("UNSAFE_PATH");
    std::wstring stem = s.substr(0, s.find(L'.'));
    for (auto& c : stem) if (c >= L'a' && c <= L'z') c = static_cast<wchar_t>(c - (L'a' - L'A'));
    if (stem == L"CON" || stem == L"PRN" || stem == L"AUX" || stem == L"NUL" ||
        stem == L"CLOCK$" || stem == L"CONIN$" || stem == L"CONOUT$" ||
        (stem.size() == 4 && (stem.substr(0, 3) == L"COM" || stem.substr(0, 3) == L"LPT") &&
         stem[3] >= L'0' && stem[3] <= L'9')) fail("UNSAFE_PATH");
}
std::vector<std::wstring> split(const std::wstring& s) {
    std::vector<std::wstring> out;
    size_t start = 0;
    for (;;) {
        auto end = s.find(L'/', start);
        auto part = s.substr(start, end == std::wstring::npos ? end : end - start);
        component(part); out.push_back(part);
        if (end == std::wstring::npos) break;
        start = end + 1;
    }
    return out;
}
bool allowed(const std::string& s) {
    static const std::array<const char*, 5> names = {
        "outputs/quantsmith-sandbox/monthly-demo/health.json",
        "outputs/quantsmith-sandbox/monthly-demo/portfolio.json",
        "work/moex_monthly_demo.py", "work/moex_archive.py", "work/moex_cash_rates.py"
    };
    return std::any_of(names.begin(), names.end(), [&](const char* n) { return s == n; });
}
std::wstring finalName(HANDLE h, DWORD flags) {
    std::array<wchar_t, 32768> buf{};
    DWORD n = GetFinalPathNameByHandleW(h, buf.data(), static_cast<DWORD>(buf.size()), flags);
    if (!n || n >= buf.size()) fail("UNSAFE_PATH");
    return std::wstring(buf.data(), n);
}
struct Info {
    FILE_ATTRIBUTE_TAG_INFO tag{};
    FILE_ID_INFO id{};
    FILE_STANDARD_INFO standard{};
    FILE_BASIC_INFO basic{};
};
Info info(HANDLE h, bool directory, const std::wstring& expected, ULONGLONG volume) {
    Info i;
    if (GetFileType(h) != FILE_TYPE_DISK ||
        !GetFileInformationByHandleEx(h, FileAttributeTagInfo, &i.tag, sizeof(i.tag)) ||
        !GetFileInformationByHandleEx(h, FileIdInfo, &i.id, sizeof(i.id)) ||
        !GetFileInformationByHandleEx(h, FileStandardInfo, &i.standard, sizeof(i.standard)) ||
        !GetFileInformationByHandleEx(h, FileBasicInfo, &i.basic, sizeof(i.basic))) fail("UNSAFE_PATH");
    constexpr DWORD bad = FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_OFFLINE |
        FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;
    if (i.tag.ReparseTag || (i.tag.FileAttributes & bad) ||
        !!(i.tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != directory ||
        !!i.standard.Directory != directory || i.standard.DeletePending ||
        (!directory && i.standard.NumberOfLinks != 1) ||
        (volume != 0 && volume != i.id.VolumeSerialNumber) ||
        finalName(h, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS) != expected) fail("UNSAFE_PATH");
    return i;
}
std::string volumeId(const Info& i) { return hex(&i.id.VolumeSerialNumber, sizeof(i.id.VolumeSerialNumber)); }
std::string fileId(const Info& i) { return hex(i.id.FileId.Identifier, sizeof(i.id.FileId.Identifier)); }

using NtOpen = NTSTATUS (NTAPI*)(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES, PIO_STATUS_BLOCK,
    PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG);
Owned relativeOpen(HANDLE parent, const std::wstring& name, bool directory) {
    component(name);
    static auto nt = reinterpret_cast<NtOpen>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtCreateFile"));
    if (!nt) fail("READER_UNAVAILABLE");
    UNICODE_STRING us{};
    us.Buffer = const_cast<PWSTR>(name.data());
    us.Length = static_cast<USHORT>(name.size() * sizeof(wchar_t));
    us.MaximumLength = us.Length;
    OBJECT_ATTRIBUTES oa{};
    oa.Length = sizeof(oa); oa.RootDirectory = parent; oa.ObjectName = &us;
    oa.Attributes = 0x1000; // OBJ_DONT_REPARSE; intentionally no OBJ_CASE_INSENSITIVE.
    IO_STATUS_BLOCK ios{};
    HANDLE h = INVALID_HANDLE_VALUE;
    // Asynchronous final handle is mandatory for FSCTL_REQUEST_OPLOCK.
    constexpr ULONG openReparse = 0x00200000, directoryOnly = 1, nonDirectory = 0x40;
    const auto status = nt(&h, FILE_READ_DATA | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
        &oa, &ios, nullptr, 0, FILE_SHARE_READ, 1 /* FILE_OPEN */,
        openReparse | (directory ? directoryOnly : nonDirectory), nullptr, 0);
    if (status < 0) {
        if (h != INVALID_HANDLE_VALUE && h != nullptr) CloseHandle(h);
        if (status == static_cast<NTSTATUS>(0xC0000043L)) fail("SOURCE_BUSY");
        if (status == static_cast<NTSTATUS>(0xC000050BL) || status == static_cast<NTSTATUS>(0xC0000275L))
            fail("UNSAFE_PATH");
        fail("SOURCE_UNAVAILABLE");
    }
    return own(h);
}
struct Chain {
    std::vector<Owned> handles;
    std::vector<std::wstring> names;
    Info base{};
    ULONGLONG volume = 0;
    void append(Owned h, const std::wstring& expected) {
        auto i = info(h->value, true, expected, volume);
        if (handles.empty()) volume = i.id.VolumeSerialNumber;
        base = i; names.push_back(expected); handles.push_back(std::move(h));
    }
    void check() const {
        for (size_t n = 0; n < handles.size(); ++n) info(handles[n]->value, true, names[n], volume);
    }
};
Chain openBase(const std::wstring& base) {
    if (base.size() < 4 || base.size() > 1024 || base[0] < L'A' || base[0] > L'Z' ||
        base[1] != L':' || base[2] != L'/') fail("UNSAFE_PATH");
    const auto parts = split(base.substr(3));
    const std::wstring dos = base.substr(0, 2);
    std::array<wchar_t, 1024> device{};
    if (!QueryDosDeviceW(dos.c_str(), device.data(), static_cast<DWORD>(device.size())))
        fail("UNSAFE_PATH");
    const std::wstring target(device.data()), prefix = L"\\Device\\HarddiskVolume";
    if (target.rfind(prefix, 0) != 0 || target.size() == prefix.size() ||
        target.find_first_not_of(L"0123456789", prefix.size()) != std::wstring::npos)
        fail("UNSAFE_PATH"); // SUBST, network mappings and device aliases are unsupported.
    std::wstring expected = L"\\\\?\\" + dos + L"\\";
    auto root = own(CreateFileW(expected.c_str(), FILE_READ_DATA | FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    std::array<wchar_t, 64> fs{};
    if (!GetVolumeInformationByHandleW(root->value, nullptr, 0, nullptr, nullptr, nullptr,
        fs.data(), static_cast<DWORD>(fs.size())) || std::wstring(fs.data()) != L"NTFS")
        fail("UNSAFE_PATH");
    const auto guid = finalName(root->value, FILE_NAME_NORMALIZED | VOLUME_NAME_GUID);
    if (guid.rfind(L"\\\\?\\Volume{", 0) != 0 || guid.back() != L'\\' ||
        GetDriveTypeW(guid.c_str()) != DRIVE_FIXED) fail("UNSAFE_PATH");
    Chain chain;
    chain.append(std::move(root), expected);
    for (const auto& part : parts) {
        if (expected.back() != L'\\') expected += L'\\';
        expected += part;
        auto h = relativeOpen(chain.handles.back()->value, part, true);
        chain.append(std::move(h), expected);
    }
    return chain;
}
struct Oplock {
    HANDLE file;
    Handle event;
    OVERLAPPED operation{};
    REQUEST_OPLOCK_INPUT_BUFFER input{};
    REQUEST_OPLOCK_OUTPUT_BUFFER output{};
    bool pending = false;
    explicit Oplock(HANDLE h) : file(h), event(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {
        if (!event.value) fail("READER_UNAVAILABLE");
        operation.hEvent = event.value;
        input.StructureVersion = REQUEST_OPLOCK_CURRENT_VERSION;
        input.StructureLength = sizeof(input);
        input.RequestedOplockLevel = OPLOCK_LEVEL_CACHE_READ | OPLOCK_LEVEL_CACHE_HANDLE;
        input.Flags = REQUEST_OPLOCK_INPUT_FLAG_REQUEST;
        DWORD bytes = 0;
        BOOL ok = DeviceIoControl(file, FSCTL_REQUEST_OPLOCK, &input, sizeof(input),
            &output, sizeof(output), &bytes, &operation);
        // Only a pending request is a granted Windows 7 oplock. A pre-existing
        // writable mapping must cause refusal; never fall back to a legacy lock.
        if (ok || GetLastError() != ERROR_IO_PENDING) fail("SOURCE_BUSY");
        pending = true;
    }
    void check() const {
        if (WaitForSingleObject(event.value, 0) != WAIT_TIMEOUT) fail("SOURCE_CHANGED");
    }
    ~Oplock() {
        if (pending) {
            CancelIoEx(file, &operation);
            DWORD ignored = 0;
            GetOverlappedResult(file, &operation, &ignored, TRUE);
        }
    }
};
std::string base64(const std::vector<unsigned char>& b) {
    constexpr char chars[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out; out.reserve((b.size() + 2) / 3 * 4);
    for (size_t n = 0; n < b.size(); n += 3) {
        unsigned v = static_cast<unsigned>(b[n]) << 16;
        if (n + 1 < b.size()) v |= static_cast<unsigned>(b[n + 1]) << 8;
        if (n + 2 < b.size()) v |= b[n + 2];
        out += chars[(v >> 18) & 63]; out += chars[(v >> 12) & 63];
        out += n + 1 < b.size() ? chars[(v >> 6) & 63] : '=';
        out += n + 2 < b.size() ? chars[v & 63] : '=';
    }
    return out;
}
bool same(const Info& a, const Info& b) {
    return a.id.VolumeSerialNumber == b.id.VolumeSerialNumber &&
        !memcmp(a.id.FileId.Identifier, b.id.FileId.Identifier, sizeof(a.id.FileId.Identifier)) &&
        a.standard.EndOfFile.QuadPart == b.standard.EndOfFile.QuadPart &&
        a.standard.NumberOfLinks == b.standard.NumberOfLinks &&
        a.basic.CreationTime.QuadPart == b.basic.CreationTime.QuadPart &&
        a.basic.LastWriteTime.QuadPart == b.basic.LastWriteTime.QuadPart &&
        a.basic.ChangeTime.QuadPart == b.basic.ChangeTime.QuadPart &&
        a.tag.FileAttributes == b.tag.FileAttributes;
}
#ifdef PD_READER_FIXTURE
std::function<void(const char*)> fixtureHook;
HANDLE fixtureOplockEvent = nullptr;
void checkpoint(const char* phase) { if (fixtureHook) fixtureHook(phase); }
#else
void checkpoint(const char*) {}
#endif
std::string process(const std::array<std::string, 6>& request) {
    if (request[0] != "PDR1" || (request[1] != "READ" && request[1] != "VERIFY")) fail("INVALID_ARGUMENT");
    const bool read = request[1] == "READ";
    const auto base = wide(unhex(request[2]));
    if (!read && (request[3] != "-" || request[4] != "-" || request[5] != "-")) fail("INVALID_ARGUMENT");
    std::string path;
    if (read) {
        path = unhex(request[3]);
        split(wide(path));
        if (!allowed(path)) fail("ACCESS_DENIED");
        if (request[4].size() != 16 || request[5].size() != 32) fail("INVALID_ARGUMENT");
        unhex(request[4]); unhex(request[5]);
    }
    auto chain = openBase(base);
    const auto vol = volumeId(chain.base), root = fileId(chain.base);
    if (read && (request[4] != vol || request[5] != root)) fail("SOURCE_CHANGED");
    const std::string header = "{\"protocol\":1,\"version\":\"" + std::string(Version) +
        "\",\"ok\":true,\"volumeId\":\"" + vol + "\",\"rootId\":\"" + root + "\"";
    if (!read) { chain.check(); return header + "}"; }
    checkpoint("base-open");
    const auto parts = split(wide(path));
    auto expected = chain.names.back();
    for (size_t n = 0; n + 1 < parts.size(); ++n) {
        expected += L"\\" + parts[n];
        auto h = relativeOpen(chain.handles.back()->value, parts[n], true);
        chain.append(std::move(h), expected);
    }
    checkpoint("parents-open");
    auto file = relativeOpen(chain.handles.back()->value, parts.back(), false);
    expected += L"\\" + parts.back();
    Oplock lock(file->value);
    lock.check();
    const auto before = info(file->value, false, expected, chain.volume);
    if (before.standard.EndOfFile.QuadPart < 0 || before.standard.EndOfFile.QuadPart > static_cast<LONGLONG>(MaxBytes))
        fail("FILE_TOO_LARGE");
#ifdef PD_READER_FIXTURE
    fixtureOplockEvent = lock.event.value;
#endif
    checkpoint("locked");
    lock.check();
    std::vector<unsigned char> data(MaxBytes + 1);
    size_t count = 0;
    while (count < data.size()) {
        Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
        if (!event.value) fail("READER_UNAVAILABLE");
        OVERLAPPED op{}; op.hEvent = event.value; op.Offset = static_cast<DWORD>(count);
        DWORD got = 0;
        BOOL ok = ReadFile(file->value, data.data() + count,
            static_cast<DWORD>(std::min<size_t>(65536, data.size() - count)), &got, &op);
        if (!ok) {
            DWORD error = GetLastError();
            if (error == ERROR_HANDLE_EOF) break;
            if (error != ERROR_IO_PENDING) fail("SOURCE_UNAVAILABLE");
            // Host owns the 10s deadline and terminates this process on timeout.
            ok = GetOverlappedResult(file->value, &op, &got, TRUE);
            if (!ok && GetLastError() != ERROR_HANDLE_EOF) fail("SOURCE_UNAVAILABLE");
        }
        lock.check();
        if (!got) break;
        count += got;
        if (count > MaxBytes) fail("FILE_TOO_LARGE");
    }
    data.resize(count);
    checkpoint("read");
    if (static_cast<LONGLONG>(count) != before.standard.EndOfFile.QuadPart ||
        !same(before, info(file->value, false, expected, chain.volume))) fail("SOURCE_CHANGED");
    chain.check();
    lock.check();
    // Encode while all handles/oplock remain held. Once bytes are copied and the
    // final break check passes they represent that interval, not future contents.
    const std::string result = header + ",\"byteLength\":" + std::to_string(count) +
        ",\"mtimeTicks\":\"" + std::to_string(before.basic.LastWriteTime.QuadPart) +
        "\",\"content\":\"" + base64(data) + "\"}";
    lock.check();
    return result;
}
std::array<std::string, 6> input(bool requireEof = true) {
    std::array<std::string, 6> lines;
    size_t bytes = 0;
    for (auto& line : lines) {
        for (;;) {
            int c = std::cin.get();
            if (c == EOF || ++bytes > 16384) fail("INVALID_ARGUMENT");
            if (c == '\n') break;
            if (c < 32 || c > 126) fail("INVALID_ARGUMENT");
            line += static_cast<char>(c);
        }
    }
    if (requireEof && std::cin.get() != EOF) fail("INVALID_ARGUMENT");
    return lines;
}
#ifdef PD_READER_FIXTURE
// Fixtures use ordinary disposable data. This branch is absent from the shipped
// binary. Node creates the .work directory and never supplies production paths.
int fixture(int argc, wchar_t** argv) {
    if (argc != 3) return 90;
    std::wstring path(argv[2]);
    std::replace(path.begin(), path.end(), L'/', L'\\');
    if (path.find(L"\\.work\\work17-readonly-source\\") == std::wstring::npos) return 91;
    const std::wstring mode(argv[1]);
    if (mode == L"--barrier") {
        auto r = input(false);
        auto requestedBase = wide(unhex(r[2]));
        std::replace(requestedBase.begin(), requestedBase.end(), L'/', L'\\');
        if (requestedBase != path) return 94;
        fixtureHook = [](const char* phase) {
            std::cerr << "BARRIER " << phase << '\n' << std::flush;
            int command = std::cin.get();
            if (command == 'B' && std::string(phase) == "locked") {
                if (WaitForSingleObject(fixtureOplockEvent, 5000) != WAIT_OBJECT_0)
                    fail("READER_UNAVAILABLE"); // Missing a real break must fail the test.
            } else if (command != 'C') fail("INVALID_ARGUMENT");
        };
        std::cout << process(r) << '\n';
        return 0;
    }
    if (mode == L"--mapped" || mode == L"--writer") {
        auto file = own(CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr));
        if (mode == L"--writer") {
            std::cout << "READY\n" << std::flush;
            std::cin.get();
            return 0;
        }
        auto mapping = own(CreateFileMappingW(file->value, nullptr, PAGE_READWRITE, 0, 0, nullptr));
        void* view = MapViewOfFile(mapping->value, FILE_MAP_WRITE, 0, 0, 0);
        if (!view) return 92;
        file.reset(); // Critical case: writable section outlives the original handle.
        std::cout << "READY\n" << std::flush;
        std::cin.get();
        static_cast<volatile unsigned char*>(view)[0] = 88;
        FlushViewOfFile(view, 1);
        UnmapViewOfFile(view);
        return 0;
    }
    return 93;
}
#endif
} // namespace
int wmain(int argc, wchar_t** argv) {
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    try {
#ifdef PD_READER_FIXTURE
        if (argc != 1) return fixture(argc, argv);
#else
        (void)argv;
        if (argc != 1) fail("INVALID_ARGUMENT");
#endif
        std::cout << process(input()) << '\n';
        return std::cout.good() ? 0 : 2;
    } catch (const Failure& e) {
        std::cout << "{\"protocol\":1,\"version\":\"" << Version << "\",\"ok\":false,\"code\":\"" << e.code << "\"}\n";
        return 0;
    } catch (...) {
        std::cout << "{\"protocol\":1,\"version\":\"" << Version << "\",\"ok\":false,\"code\":\"READER_UNAVAILABLE\"}\n";
        return 0;
    }
}
