// Build-machine utility. Private key material stays in the Windows CNG store.
using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

internal static class Release {
    static CngKey Open(string name,bool initialize){
        if(CngKey.Exists(name))return CngKey.Open(name);
        if(!initialize)throw new InvalidOperationException("Missing signing key");
        var options=new CngKeyCreationParameters{ExportPolicy=CngExportPolicies.None,KeyUsage=CngKeyUsages.Signing};
        options.Parameters.Add(new CngProperty("Length",BitConverter.GetBytes(3072),CngPropertyOptions.None));
        return CngKey.Create(CngAlgorithm.Rsa,name,options);
    }
    static string Hash(string path){
        using(var file=File.OpenRead(path))
        using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(file)).Replace("-","").ToLowerInvariant();
    }
    static void Main(string[] args){
        var dir=args[1];
        var version=args[2];
        if(!Regex.IsMatch(version,@"\A\d+\.\d+\.\d+\z"))throw new InvalidDataException();
        bool init=args[0]=="initialize",lab=args[0].StartsWith("lab");
        bool reserve=args[0]=="reserve";
        if(!init&&!lab&&!reserve&&args[0]!="sign")throw new ArgumentException();
        var anchors=args[3];
        using(var key=lab?Open("Covo.Update.Test.1",true):Open(reserve?"Covo.Update.Reserve.1":"Covo.Update.Primary.1",init))
        using(var other=lab?Open("Covo.Update.Test.2",true):init?Open("Covo.Update.Reserve.1",true):null)
        using(var rsa=new RSACng(key))
        using(var backup=other==null?null:new RSACng(other)){
            var pub=Convert.ToBase64String(rsa.Key.Export(CngKeyBlobFormat.GenericPublicBlob));
            if(backup!=null){
                string pair=pub+"\n"+Convert.ToBase64String(backup.Key.Export(CngKeyBlobFormat.GenericPublicBlob))+"\n";
                if((init&&!File.Exists(anchors))||args[0]=="lab-init")File.WriteAllText(anchors,pair,Encoding.ASCII);
                if(File.ReadAllText(anchors).Replace("\r","")!=pair)throw new CryptographicException("Public key mismatch");
            }
            var keys=File.ReadAllLines(anchors);
            if(keys.Length!=2||keys[reserve?1:0]!=pub)throw new CryptographicException("Wrong signing key");
            if(init||args[0]=="lab-init")return;
            string packed=Path.Combine(dir,"app.gz");
            string binary=args[4];
            string floor=args[5];
            if(!Regex.IsMatch(floor,@"\A\d+\.\d+\.\d+\z")||new Version(floor)>new Version(version))throw new InvalidDataException();
            foreach(string target in lab?new[]{version,"0.1.1","0.1.2"}:new[]{version}){
                string source=target==version?binary:Path.Combine(dir,target+".exe");
                if(target!=version){
                    File.Copy(binary,source,true);
                    using(var f=File.OpenWrite(source)){f.Position=f.Length;f.WriteByte((byte)new Version(target).Build);}
                    packed=Path.Combine(dir,target+".gz");
                    using(var zip=new System.IO.Compression.GZipStream(File.Create(packed),System.IO.Compression.CompressionMode.Compress))
                    using(var f=File.OpenRead(source))f.CopyTo(zip);
                }
                string manager=Path.Combine(dir,"Covo.exe");
                if(target=="0.1.2"&&lab){
                    var fixture=Path.Combine(dir,"manager-test.exe");
                    File.Copy(manager,fixture,true);
                    using(var file=File.OpenWrite(fixture)){file.Position=file.Length;file.WriteByte(2);}
                    manager=fixture;
                }
                string data=String.Join("\n",new[]{"covo.windows.x64.v1",target,floor,
                    new FileInfo(packed).Length.ToString(),Hash(packed),Hash(source), "1",Hash(manager)});
                byte[] message=Encoding.ASCII.GetBytes(data);
                var signer=lab&&target=="0.1.2"?backup:rsa;
                var signature=signer.SignData(message,HashAlgorithmName.SHA256,RSASignaturePadding.Pss);
                File.WriteAllText(Path.Combine(dir,target==version?"windows.release":target+".release"),Convert.ToBase64String(signature)+"\n"+data,Encoding.ASCII);
            }
        }
    }
}
