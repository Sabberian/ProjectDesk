# Матрица реализации и проверок ProjectDesk

Эта матрица описывает авторскую проверку реализации. Она не является независимым
вердиктом code/integration/requirements/UX и не закрывает старые направления автоматически.

| Требование / исходный сбой | Проверка | Ожидаемое состояние |
| --- | --- | --- |
| FR001: смешение подготовки и установки | release-evidence: independent stages; Results.detail | preparation/review не поднимают runtime/install; без идентичности unknown |
| FR002: дорогой запуск при недостатке места | native-update-resources, disk-space, limited-response | отказ до копирования; повторная проверка перед установкой |
| FR003: crash после отправки/подтверждения | dispatch-ledger, pipeline, orchestrator | прежний ID; unknown не повторяет внешнее действие; повторный ack не дублирует запись |
| FR004: obsolete worker удерживает ресурсы | orchestrator/process-lifecycle; native cancellation 3.0.12 | cancelling до подтверждения захваченного дерева; чужая очередь сохранена |
| FR005: устаревшие входы, окружение или критерии | release-evidence, runner-receipts, reviews | mismatch/missing запрещает reuse; только затронутая роль перепроверяется |
| FR006: большие бинарники и неполное evidence | T0 bridge/IO/faults; release-evidence | SHA/size/байтовая точность; короткий запрос; no-clobber; immutable bundle |
| FR007: сообщения ожидания приняты за прогресс | coordinator-notice; development-cycle-baseline | повторная сводка не создаёт событие; unknown интервалы и токены не выдумываются |
| FR008: разрешения, история, откат | consent, permission, update-compatibility, native update/rollback | явные scopes, прежние данные и откат сохранены |
| FR009 / SC006: перенос >20 KB и потеря ответа | принятый T0; 175 446 байт FF/00/CRLF через реальный MCP/HTTP bridge | identical retry verified_noop, неверные scope/hash/size отказ |
| Документальная задача заблокирована старым approvedHash | task-authority; smoke-documentary | собственные notes доступны; code/build/Unity запрещены; approvedHash неизменён |
| Делегирование теряется или расширяется | pipeline; smoke-delegation | sourceDecisionId, scope, fingerprint, отзыв и рестарт; нет нового разрешения установки |
| Четыре status-only хода ошибочно останавливают исполнителя | pipeline; task-status | running не stalled; отсутствие исполнителя исчерпывает бюджет; тишина видна как quiet |
| Ревью повторяется или не запускается после изменения окружения | reviews | один отчёт/набор findings; stale execution назначает свежую проверку затронутой роли |

Quiet означает отсутствие недавних событий, а не доказанное зависание процесса.
Автоматический запуск или завершение чужих программ из этого признака не следует.

Измеренный реальный цикл P1 и неизвестные сравнительные показатели сохранены в
[development-cycle-baseline.md](development-cycle-baseline.md). Ускорение в процентах
и сокращение токенов после новой политики не заявляются без сопоставимого замера.
Неизменённые P1/T0 и offline Electron input переиспользованы; исторические suite не
запускаются повторно ради количества проверок. Версии 3.0.13–3.0.14 имеют собственные
журналы регрессии и отдельные квитанции установки.
