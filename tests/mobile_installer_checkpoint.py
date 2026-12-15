"""Run the real private-cache checkpoint helper without Android or signing credentials."""
from pathlib import Path
import subprocess,tempfile
ROOT=Path(__file__).resolve().parents[1]
HARNESS=r'''
package ru.oktabrew.desk.mobile;
import java.io.*;
import java.nio.file.*;
public class CheckpointTest {
 interface Attempt {void run()throws Exception;}
 static void rejected(Attempt attempt)throws Exception{try{attempt.run();throw new AssertionError("unsafe restore");}catch(IOException expected){}}
 public static void main(String[] args)throws Exception{
  File cache=Files.createTempDirectory("checkpoint").toFile();File dir=new File(cache,"installer");dir.mkdir();
  File file=new File(dir,"update-123.apk");Files.write(file.toPath(),new byte[]{1,2,3});
  String identity="16/2.0.4/3/hash";
  String token=MobileInstallerCheckpoint.save(cache,file,identity,1000);
  if(!MobileInstallerCheckpoint.take(cache,token,identity,2000).equals(file))throw new AssertionError();
  rejected(()->MobileInstallerCheckpoint.take(cache,token,identity,2000));
  String changed=MobileInstallerCheckpoint.save(cache,file,identity,1000);
  rejected(()->MobileInstallerCheckpoint.take(cache,changed,"other",2000));
  String expired=MobileInstallerCheckpoint.save(cache,file,identity,1000);
  rejected(()->MobileInstallerCheckpoint.take(cache,expired,identity,601001));
  String future=MobileInstallerCheckpoint.save(cache,file,identity,1000);
  rejected(()->MobileInstallerCheckpoint.take(cache,future,identity,999));
  rejected(()->MobileInstallerCheckpoint.take(cache,"../restore",identity,2000));
  File outside=Files.createTempFile("unowned",".apk").toFile();
  rejected(()->MobileInstallerCheckpoint.save(cache,outside,identity,1000));
  String cancelled=MobileInstallerCheckpoint.save(cache,file,identity,1000);MobileInstallerCheckpoint.remove(cache,cancelled);
  rejected(()->MobileInstallerCheckpoint.take(cache,cancelled,identity,2000));
  String symlink=MobileInstallerCheckpoint.save(cache,file,identity,1000);file.delete();Files.createSymbolicLink(file.toPath(),outside.toPath());
  rejected(()->MobileInstallerCheckpoint.take(cache,symlink,identity,2000));
 }
}
'''
with tempfile.TemporaryDirectory() as temp:
 root=Path(temp);(root/'CheckpointTest.java').write_text(HARNESS)
 subprocess.run(['java','-m','jdk.compiler/com.sun.tools.javac.Main','-d',str(root),str(ROOT/'android/mobile/MobileInstallerCheckpoint.java'),str(root/'CheckpointTest.java')],check=True)
 subprocess.run(['java','-Djava.io.tmpdir='+str(root),'-cp',str(root),'ru.oktabrew.desk.mobile.CheckpointTest'],check=True)
print('Single-use private checkpoint, expiry, metadata, path, symlink and cancel cases PASS')
