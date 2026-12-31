using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace Covo {
    internal sealed class Window : Form {
        public bool Farewell {get;set;}
        readonly CheckBox purge=new CheckBox();
        public bool Purge {get{return purge.Checked;}}
        public void OfferPurge(){amount.Visible=false;purge.Visible=true;}
        readonly Label title=new Label(), detail=new Label(), amount=new Label();
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr handle,int attribute,ref int value,int length);
        protected override void OnHandleCreated(EventArgs e){
            base.OnHandleCreated(e);
            int enable=1;
            DwmSetWindowAttribute(Handle,20,ref enable,4);
        }
        readonly ContextMenuStrip menu=new ContextMenuStrip();
        readonly Button startup=new Button();
        int selected;
        readonly string[] choices={"サインイン時に起動しない","サインイン時にトレイに常駐","サインイン時にウィンドウを開く"};
        void SelectMode(int i){
            selected=i;
            startup.Text=i<0?"":choices[i];
        }
        readonly Button primary=new Button(), cancel=new Button();
        readonly Font heading=new Font("Yu Gothic UI",17,FontStyle.Bold);
        readonly Font normal=new Font("Yu Gothic UI",10);
        int percent;
        bool working;
        Action action;
        static Color Ink=Color.FromArgb(243,246,255);
        static Color Panel=Color.FromArgb(24,26,36);
        static Color Accent=Color.FromArgb(78,85,221);
        public Window() {
            Text="Covo"; Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor=Panel; ForeColor=Ink; Font=normal;
            DoubleBuffered=true; FormBorderStyle=FormBorderStyle.FixedSingle;
            MaximizeBox=false; StartPosition=FormStartPosition.CenterScreen;
            ClientSize=new Size(520,432);
            foreach(var item in new[]{title,detail,amount}){
                item.TextAlign=ContentAlignment.MiddleCenter;
                item.BackColor=Panel; Controls.Add(item);
            }
            title.Font=heading; title.SetBounds(14,166,492,46);
            detail.ForeColor=Color.FromArgb(191,198,219); detail.SetBounds(24,216,472,52);
            amount.SetBounds(30,276,460,36);

            menu.Font=normal;menu.ShowImageMargin=false;
            for(int i=0;i<choices.Length;i++){
                int index=i;
                menu.Items.Add(choices[i],null,(s,e)=>SelectMode(index));
            }
            startup.ForeColor=Ink;startup.BackColor=Color.FromArgb(44,47,64);
            startup.FlatStyle=FlatStyle.Flat;startup.FlatAppearance.BorderSize=0;
            startup.TextAlign=ContentAlignment.MiddleLeft;startup.Padding=new Padding(12,0,0,0);
            startup.SetBounds(60,281,400,41);startup.Cursor=Cursors.Hand;
            startup.Click+=(s,e)=>{menu.MinimumSize=new Size(startup.Width,0);menu.Show(startup,0,startup.Height);};
            startup.Paint+=(s,e)=>{
                int x=startup.Width-23,y=startup.Height/2;
                using(var pen=new Pen(Ink,1.6f)){
                    e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
                    e.Graphics.DrawLines(pen,new[]{new Point(x-5,y-2),new Point(x,y+3),new Point(x+5,y-2)});
                }
            };
            startup.Disposed+=(s,e)=>menu.Dispose();
            Controls.Add(startup);
            purge.Text="端末登録、ログイン情報、暗号鍵、キャッシュも削除する";
            purge.Visible=false;purge.ForeColor=Ink;purge.Cursor=Cursors.Hand;
            purge.SetBounds(40,274,440,64);Controls.Add(purge);purge.BringToFront();
            foreach(var b in new[]{primary,cancel}){
                b.FlatStyle=FlatStyle.Flat;b.FlatAppearance.BorderSize=0;
                b.Cursor=Cursors.Hand;b.ForeColor=Color.White;
                b.BackColor=b==primary?Accent:Color.FromArgb(48,52,69);
                Controls.Add(b);
            }
            primary.SetBounds(212,354,248,46);cancel.SetBounds(60,354,140,46);
            primary.Click+=(s,e)=>{if(!working&&action!=null)action();};
            cancel.Click+=(s,e)=>Close();
            AcceptButton=primary;CancelButton=cancel;
            FormClosing+=(s,e)=>{if(working&&e.CloseReason==CloseReason.UserClosing)e.Cancel=true;};
            AutoScaleDimensions=new SizeF(96,96);
            AutoScaleMode=AutoScaleMode.Dpi;
        }
        public void UpdateChoices(){
            choices[0]="自動取得し、終了・再起動時に更新";
            choices[1]="自動取得し、非操作時に更新";
            choices[2]="手動で更新";
            for(int i=0;i<choices.Length;i++)menu.Items[i].Text=choices[i];
        }
        public int Startup {get{return selected;}}
        public void Page(string caption,string message,string button,Action callback,int choice=-1,string back="キャンセル"){
            purge.Visible=false;working=false;title.Text=caption;detail.Text=message;amount.Text="";
            startup.Visible=choice>=0;SelectMode(choice);detail.Visible=true;
            primary.Visible=button!=null;primary.Text=button;action=callback;
            cancel.Visible=back!=null;cancel.Text=back;
            if(back==null)primary.SetBounds(WidthAt(60),WidthAt(354),WidthAt(400),WidthAt(46));
            else primary.SetBounds(WidthAt(212),WidthAt(354),WidthAt(248),WidthAt(46));
            primary.Focus();Invalidate();
        }
        int WidthAt(int value){return (int)Math.Round(value*ClientSize.Width/520.0);}
        public void Progress(string caption,int value){
            if(InvokeRequired){Invoke(new Action<string,int>(Progress),caption,value);return;}
            purge.Visible=false;amount.Visible=true;working=true;percent=value;title.Text=caption;
            detail.Visible=false;startup.Visible=primary.Visible=cancel.Visible=false;
            amount.Text=value+" %";Invalidate();
        }
        protected override void OnPaint(PaintEventArgs e){
            base.OnPaint(e);
            var g=e.Graphics;
            float scale=ClientSize.Width/520f;
            g.ScaleTransform(scale,scale);
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.InterpolationMode=InterpolationMode.HighQualityBicubic;
            // Draw two speech bubbles at the current DPI. The face changes with the page.
            using(var blue=new LinearGradientBrush(new Rectangle(199,48,96,95),Color.FromArgb(96,206,255),Color.FromArgb(99,95,236),70f)){
                g.FillEllipse(blue,200,56,83,81);
                g.FillPolygon(blue,new[]{new Point(211,107),new Point(202,141),new Point(234,130)});
            }
            using(var edge=new Pen(Panel,11){LineJoin=LineJoin.Round})
            using(var bubble=new GraphicsPath()){
                bubble.AddArc(229,31,91,89,65,332);
                bubble.AddLine(311,102,317,121);
                bubble.CloseFigure();
                g.DrawPath(edge,bubble);
                g.FillPath(Brushes.White,bubble);
            }
            using(var pen=new Pen(Color.FromArgb(35,39,71),5){StartCap=LineCap.Round,EndCap=LineCap.Round}){
                if(Farewell){
                    g.DrawLine(pen,252,72,264,67);g.DrawLine(pen,285,67,297,72);
                    g.DrawArc(pen,262,87,25,18,205,130);
                    g.FillEllipse(Brushes.DeepSkyBlue,292,78,7,11);
                }else{
                    g.DrawArc(pen,251,66,14,15,200,140);
                    g.DrawArc(pen,284,66,14,15,200,140);
                    g.DrawArc(pen,260,73,29,20,28,124);
                }
            }
            using(var glow=new SolidBrush(Color.FromArgb(144,191,255))){
                foreach(var pos in new[]{new Point(207,42),new Point(337,75),new Point(302,139)}){
                    int x=pos.X,y=pos.Y,r=x==207?9:6;
                    g.FillPolygon(glow,new[]{new Point(x,y-r),new Point(x+2,y-2),new Point(x+r,y),new Point(x+2,y+2),new Point(x,y+r),new Point(x-2,y+2),new Point(x-r,y),new Point(x-2,y-2)});
                }
            }
            if(working){
                using(var rail=new SolidBrush(Color.FromArgb(54,59,80)))g.FillRectangle(rail,60,263,400,6);
                if(percent>0)using(var fill=new LinearGradientBrush(new Rectangle(60,263,400,6),Color.FromArgb(127,112,255),Color.FromArgb(79,212,237),0f))
                    g.FillRectangle(fill,60,263,4*percent,6);
            }
        }
        protected override void Dispose(bool disposing){
            if(disposing){heading.Dispose();normal.Dispose();}
            base.Dispose(disposing);
        }
    }
}
