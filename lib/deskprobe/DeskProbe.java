package desk.probe;

import java.nio.file.*;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import net.minecraft.client.*;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.core.BlockPos;
import net.minecraft.world.*;
import net.minecraft.world.item.*;
import net.minecraft.world.level.*;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.levelgen.WorldOptions;
import net.minecraft.world.level.levelgen.presets.WorldPresets;
import net.minecraft.world.level.storage.LevelResource;
import net.minecraft.world.phys.BlockHitResult;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.client.event.*;

@Mod("deskprobe")
public final class DeskProbe {
    private Path dir,world;
    private String name;
    private int phase,ticks;
    private volatile boolean ready,placed,crouched;
    private long deadline,hold;
    private BlockPos mark;
    private double start;
    private float yaw,pitch;
    private boolean armed,held;
    public DeskProbe(){
        NeoForge.EVENT_BUS.addListener(this::tick);
        NeoForge.EVENT_BUS.addListener(this::key);
        NeoForge.EVENT_BUS.addListener(this::button);
        NeoForge.EVENT_BUS.addListener(this::scroll);
    }
    private void key(InputEvent.Key e){manual();}
    private void button(InputEvent.MouseButton.Pre e){manual();}
    private void scroll(InputEvent.MouseScrollingEvent e){manual();}
    private void manual(){if(armed)abort("manual");}
    private void log(String line){
        try{Files.writeString(dir.resolve("desk-events.txt"),line+"\n",StandardOpenOption.CREATE,StandardOpenOption.APPEND);}
        catch(Exception ex){throw new IllegalStateException(ex);}
    }
    private void release(){
        var o=Minecraft.getInstance().options;
        o.keyUp.setDown(false);
        o.keyShift.setDown(false);
        o.keyUse.setDown(false);
        held=false;
    }
    private boolean clear(){
        var o=Minecraft.getInstance().options;
        return !o.keyUp.isDown()&&!o.keyShift.isDown()&&!o.keyUse.isDown();
    }
    private void abort(String reason){
        armed=false;phase=-1;release();
        log("STOP "+reason+" clear="+clear());
    }
    private void next(int n){phase=n;ticks=0;}
    private void tick(ClientTickEvent.Pre e){
        if(phase<0)return;
        var m=Minecraft.getInstance();
        try{
            if(phase==0){
                if(!(m.screen instanceof TitleScreen)||m.getOverlay()!=null||!m.isWindowActive())return;
                phase=-1;
                dir=m.gameDirectory.toPath().toRealPath();
                String id=Files.readString(dir.resolve("desk-once.txt")).trim();
                if(!UUID.fromString(id).toString().equals(id)||!dir.getParent().getFileName().toString().equals("ProjectDesk-"+id))return;
                name="DeskProbe-"+id;
                world=dir.resolve("saves").resolve(name);
                if(Files.exists(dir.resolve("saves"))){
                    if(Files.isSymbolicLink(dir.resolve("saves")))return;
                    try(var files=Files.list(dir.resolve("saves"))){if(files.findAny().isPresent())return;}
                }
                Files.createFile(dir.resolve("desk-events.txt"));
                log("BEGIN "+id);
                deadline=System.nanoTime()+TimeUnit.MINUTES.toNanos(5);
                next(1);
                var settings=new LevelSettings(name,GameType.CREATIVE,false,Difficulty.PEACEFUL,false,new GameRules(),WorldDataConfiguration.DEFAULT);
                m.createWorldOpenFlows().createFreshLevel(name,settings,new WorldOptions(9173L,false,false),WorldPresets::createNormalWorldDimensions,m.screen);
                return;
            }
            if(System.nanoTime()>deadline){abort("deadline");return;}
            var server=m.getSingleplayerServer();
            var p=m.player;
            if(phase==7){
                if(m.screen instanceof TitleScreen&&server==null&&m.getOverlay()==null&&++ticks>35){
                    if(!Files.isRegularFile(world.resolve("level.dat"))){abort("save");return;}
                    log("SAVED");next(8);
                    m.createWorldOpenFlows().openWorld(name,()->abort("open"));
                }
                return;
            }
            if(armed&&(!m.isWindowActive()||m.screen!=null||m.isPaused()||server==null||p==null||m.getOverlay()!=null)){abort("focus");return;}
            if(server==null||p==null||m.screen!=null||m.getOverlay()!=null||!m.isWindowActive())return;
            if(server.isPublished()||!server.getWorldPath(LevelResource.ROOT).toRealPath().equals(world)){abort("scope");return;}
            if(held&&System.nanoTime()>hold){
                release();armed=false;
                if(phase!=6||!clear()){abort("hold timeout");return;}
                log("INTERRUPTED clear=true");next(7);
                m.level.disconnect();m.disconnect(new TitleScreen());return;
            }
            if(armed&&phase>=3&&(Math.abs(p.getYRot()-yaw)>0.3||Math.abs(p.getXRot()-pitch)>0.3)){abort("camera");return;}
            ticks++;
            if(phase==1&&ticks>25){
                armed=true;next(2);
                var id=p.getUUID();
                server.execute(()->{
                    var sp=server.getPlayerList().getPlayer(id);
                    if(sp==null)return;
                    var level=server.overworld();
                    int x=sp.getBlockX(),z=sp.getBlockZ();
                    for(int i=-4;i<=4;i++)for(int k=-4;k<=8;k++)
                        level.setBlockAndUpdate(new BlockPos(x+i,299,z+k),Blocks.STONE.defaultBlockState());
                    sp.getInventory().setItem(0,new ItemStack(Items.GOLD_BLOCK,8));
                    sp.teleportTo(level,x+.5,300,z+.5,0,0);
                    ready=true;
                });
            }else if(phase==2&&ready&&ticks>20&&p.onGround()&&Math.abs(p.getY()-300)<.1&&p.getMainHandItem().is(Items.GOLD_BLOCK)){
                if(!clear()){abort("busy");return;}
                yaw=p.getYRot();pitch=p.getXRot();start=p.getZ();
                hold=System.nanoTime()+TimeUnit.SECONDS.toNanos(2);
                held=true;m.options.keyUp.setDown(true);next(3);
            }else if(phase==3&&ticks>=10){
                release();double delta=p.getZ()-start;
                log("WALK "+delta);
                if(delta<.25||delta>4){abort("movement");return;}
                p.turn(30,430);yaw=p.getYRot();pitch=p.getXRot();
                log("AIM "+yaw+" "+pitch);
                hold=System.nanoTime()+TimeUnit.SECONDS.toNanos(3);
                held=true;m.options.keyShift.setDown(true);next(4);
            }else if(phase==4&&ticks>=8){
                if(!p.isShiftKeyDown()||!(m.hitResult instanceof BlockHitResult hit)||hit.getBlockPos().getY()!=299){abort("aim");return;}
                mark=hit.getBlockPos().above();
                KeyMapping.click(m.options.keyUse.getKey());next(5);
            }else if(phase==5&&ticks>=3){
                var id=p.getUUID();
                server.execute(()->{
                    var sp=server.getPlayerList().getPlayer(id);
                    if(sp!=null&&sp.isShiftKeyDown())crouched=true;
                    if(crouched&&server.overworld().getBlockState(mark).is(Blocks.GOLD_BLOCK))placed=true;
                });
                if(placed){
                    log("CROUCH_USE "+mark);
                    // Deliberately expire the active hold through the same release path.
                    hold=System.nanoTime()-1;
                    next(6);
                }
            }else if(phase==8&&ticks>=25){
                if(!m.level.getBlockState(mark).is(Blocks.GOLD_BLOCK)||!clear()){abort("persistence");return;}
                log("REOPENED clear=true");phase=-1;m.level.disconnect();m.disconnect(new TitleScreen());m.stop();
            }
        }catch(Exception ex){
            if(armed||held)release();
            armed=false;phase=-1;
            if(dir!=null)log("ERROR "+ex);
        }
    }
}
