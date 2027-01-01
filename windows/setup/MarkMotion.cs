using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Reflection;
using System.Runtime.InteropServices;

namespace Covo {
    // A fixed two-sample mask keeps animation cost independent of screen resolution.
    internal sealed class MarkMotion : IDisposable {
        const int W=248,H=212;
        readonly Bitmap original,frame=new Bitmap(W,H,PixelFormat.Format32bppPArgb);
        readonly int[] mask=new int[W*H],pixels=new int[W*H];
        readonly float[] wave=new float[512];
        readonly SolidBrush[] shades=new SolidBrush[16];
        struct Grain { public int x,y; public float dx,dy,size; }
        readonly Grain[] grains=new Grain[980];
        public MarkMotion(){
            using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("mark"))
            using(var decoded=new Bitmap(stream))original=new Bitmap(decoded);
            using(var g=Graphics.FromImage(frame)){
                g.InterpolationMode=InterpolationMode.HighQualityBicubic;
                g.DrawImage(original,0,0,W,H);
            }
            var data=frame.LockBits(new Rectangle(0,0,W,H),ImageLockMode.ReadOnly,frame.PixelFormat);
            try{Marshal.Copy(data.Scan0,mask,0,mask.Length);}finally{frame.UnlockBits(data);}
            for(int i=0;i<mask.Length;i++)mask[i]=(int)((uint)mask[i]>>24);
            for(int i=0;i<wave.Length;i++)wave[i]=(float)Math.Sin(i*Math.PI/256);
            for(int i=0;i<shades.Length;i++)shades[i]=new SolidBrush(Color.FromArgb(17*i,255,255,255));
            var random=new Random(57);
            for(int i=0;i<grains.Length;i++){
                int x=random.Next(W),y=random.Next(H);
                if(mask[y*W+x]<150){i--;continue;}
                grains[i]=new Grain{x=x,y=y,dx=random.Next(-60,61),dy=random.Next(12,42),size=random.Next(12,32)*.1f};
            }
        }
        public void Still(Graphics g,bool question,bool sad,bool current,Color ink){
            var state=g.Save();
            g.TranslateTransform(260,94);
            if(question&&!sad)g.RotateTransform(-9);
            g.ScaleTransform(.323f,.323f);
            g.TranslateTransform(-192,-164);
            if(!question&&!sad&&!current)g.DrawImage(original,0,0,384,328);
            else{
                // Keep the original contours and replace just the face and emphasis strokes.
                var clip=g.Save();
                g.ExcludeClip(new Rectangle(302,0,82,52));
                g.ExcludeClip(new Rectangle(339,48,45,37));
                g.ExcludeClip(new Rectangle(326,48,15,32));
                g.DrawImage(original,0,0,384,328);
                g.Restore(clip);
                g.FillEllipse(Brushes.White,126,86,182,149);
                using(var pen=new Pen(ink,13){StartCap=LineCap.Round,EndCap=LineCap.Round})
                using(var dark=new SolidBrush(ink)){
                    if(current){
                        g.FillEllipse(dark,158,125,22,32);
                        g.DrawArc(pen,234,130,46,32,200,140);
                        g.DrawArc(pen,181,151,73,52,26,128);
                        using(var mint=new SolidBrush(Color.FromArgb(106,231,190)))
                            g.FillEllipse(mint,292,3,88,88);
                        pen.Width=11;
                        g.DrawLines(pen,new[]{new Point(316,47),new Point(331,62),new Point(357,33)});
                    }else if(sad){
                        g.DrawLine(pen,154,139,188,123);
                        g.DrawLine(pen,245,123,279,139);
                        g.DrawArc(pen,178,181,76,49,203,134);
                        g.FillEllipse(Brushes.LightSkyBlue,267,151,16,25);
                    }else{
                        g.FillEllipse(dark,158,128,24,32);
                        g.FillEllipse(dark,245,126,24,32);
                        g.DrawArc(pen,239,92,42,26,200,120);
                        g.FillEllipse(dark,204,178,24,28);
                        pen.Color=Color.White;pen.Width=14;
                        g.DrawBezier(pen,324,29,324,-3,384,1,370,35);
                        g.DrawBezier(pen,370,35,366,45,348,44,348,59);
                        g.FillEllipse(Brushes.White,339,75,18,18);
                    }
                }
            }
            g.Restore(state);
        }
        public void Draw(Graphics g,float fill,bool animate){
            if(fill<=0)return;
            if(fill>=100){g.DrawImage(original,198,41,124,106);return;}
            float level=H+24-(H+48)*fill*.01f;
            int phase=(int)(fill*7);
            for(int x=0;x<W;x++){
                float front=level+8*wave[(x*2+phase)&511];
                float back=level-4+7*wave[(x*2-phase)&511];
                for(int y=0,index=x;y<H;y++,index+=W){
                    int a=mask[index];
                    if(y<front)a=y>=back?a*4/10:0;
                    pixels[index]=unchecked(a*0x01010101);
                }
            }
            var data=frame.LockBits(new Rectangle(0,0,W,H),ImageLockMode.WriteOnly,frame.PixelFormat);
            try{Marshal.Copy(pixels,0,data.Scan0,pixels.Length);}finally{frame.UnlockBits(data);}
            g.DrawImage(frame,198,41,124,106);
            if(!animate)return;
            foreach(var p in grains){
                float distance=level+8*wave[(p.x*2+phase)&511]-p.y;
                if(distance<0||distance>74)continue;
                float t=distance/74f;
                float intensity=Math.Min(1,Math.Min(fill,100-fill)/10);
                int shade=(int)(15*(1-t)*intensity);
                if(shade==0)continue;
                float radius=p.size*(1-.6f*t);
                float x=198+p.x*.5f+p.dx*t*t;
                float y=41+p.y*.5f-p.dy*t;
                g.FillRectangle(shades[shade],x,y,radius,radius);
            }
        }
        public void Dispose(){
            original.Dispose();frame.Dispose();
            foreach(var shade in shades)shade.Dispose();
        }
    }
}
