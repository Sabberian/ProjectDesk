using System;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
class ArchiveProof {
 static int Main(string[] args) {
  try {
   using(var file=new FileStream(args[0],FileMode.Open,FileAccess.Read,FileShare.Read))
   using(var hash=SHA256.Create()){
    if(file.Length>536870912)return 2;
    Console.WriteLine(BitConverter.ToString(hash.ComputeHash(file)).Replace("-","").ToLowerInvariant());
    file.Position=0;
    using(var zip=new ZipArchive(file,ZipArchiveMode.Read,false,new UTF8Encoding(false,true))){
     if(zip.Entries.Count>12000)return 3;
     long total=0;
     byte[] buffer=new byte[65536];
     foreach(var item in zip.Entries){
      if(item.FullName.Length>512||item.Length>2147483648L)return 4;
      long length=0;
      using(var stream=item.Open()){
       hash.Initialize();
       int n;
       while((n=stream.Read(buffer,0,buffer.Length))>0){
        length+=n;total+=n;
        if(length>item.Length||total>2147483648L)return 5;
        hash.TransformBlock(buffer,0,n,buffer,0);
       }
       if(length!=item.Length)return 6;
       hash.TransformFinalBlock(buffer,0,0);
       Console.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(item.FullName))+" "+length+" "+BitConverter.ToString(hash.Hash).Replace("-","").ToLowerInvariant());
      }
     }
    }
   }
   return 0;
  }catch{return 1;}
 }
}
