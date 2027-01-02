using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace Covo {
    internal sealed class Window : Form {
        public bool Farewell {get;set;}
        // Keep native keyboard, accessibility and checked-state behavior.
        sealed class ShortcutChoice : CheckBox {
            bool hover;
            public ShortcutChoice(){
                SetStyle(ControlStyles.UserPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);
                AccessibleRole=AccessibleRole.CheckButton;
            }
            protected override void OnMouseEnter(EventArgs e){base.OnMouseEnter(e);hover=true;Invalidate();}
            protected override void OnMouseLeave(EventArgs e){base.OnMouseLeave(e);hover=false;Invalidate();}
            protected override void OnCheckedChanged(EventArgs e){base.OnCheckedChanged(e);Invalidate();}
            protected override void OnGotFocus(EventArgs e){base.OnGotFocus(e);Invalidate();}
            protected override void OnLostFocus(EventArgs e){base.OnLostFocus(e);Invalidate();}
            protected override void OnPaint(PaintEventArgs e){
                var g=e.Graphics;
                float scale=Height/42f;
                int pad=(int)Math.Round(16*scale);
                bool focus=Focused&&ShowFocusCues;
                g.Clear(Checked?(hover?Color.FromArgb(53,77,104):Color.FromArgb(43,62,85)):
                    (hover?Color.FromArgb(55,60,78):Color.FromArgb(39,43,54)));
                using(var pen=new Pen(focus?Ink:Checked?Color.FromArgb(108,153,203):Color.FromArgb(62,68,84)))
                    g.DrawRectangle(pen,0,0,Width-1,Height-1);
                TextRenderer.DrawText(g,Text,Font,new Rectangle(pad,0,Width-pad*4,Height),Ink,
                    TextFormatFlags.Left|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPadding|
                    TextFormatFlags.SingleLine|TextFormatFlags.EndEllipsis);
                g.SmoothingMode=SmoothingMode.AntiAlias;
                g.TranslateTransform(Width-23*scale,Height/2f);
                g.ScaleTransform(scale,scale);
                using(var box=new GraphicsPath()){
                    box.AddArc(-10,-10,9,9,180,90);box.AddArc(1,-10,9,9,270,90);
                    box.AddArc(1,1,9,9,0,90);box.AddArc(-10,1,9,9,90,90);box.CloseFigure();
                    using(var fill=new SolidBrush(Checked?Color.FromArgb(164,204,247):Panel))
                        g.FillPath(fill,box);
                    using(var edge=new Pen(Checked?Color.FromArgb(164,204,247):Color.FromArgb(157,171,196),1.4f))
                        g.DrawPath(edge,box);
                }
                if(Checked)using(var tick=new Pen(Color.FromArgb(25,44,69),2.3f)){
                    tick.StartCap=tick.EndCap=LineCap.Round;tick.LineJoin=LineJoin.Round;
                    g.DrawLines(tick,new[]{new Point(-5,0),new Point(-1,4),new Point(5,-4)});
                }
            }
        }
        readonly ShortcutChoice desktopLink=new ShortcutChoice();
#if LAB
        public bool DesktopChoiceVisible {get{return desktopLink.Visible;}}
        public void ToggleDesktopLink(){desktopLink.Checked=!desktopLink.Checked;}
#endif
        readonly CheckBox purge=new CheckBox();
        public bool Purge {get{return purge.Checked;}}
        public bool Removing {get;set;}
        public void OfferPurge(){Removing=true;amount.Visible=false;purge.Visible=true;}
        readonly Label title=new Label(), detail=new Label(), amount=new Label();
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr handle,int attribute,ref int value,int length);
        protected override void OnHandleCreated(EventArgs e){
            base.OnHandleCreated(e);
            int enable=1;
            DwmSetWindowAttribute(Handle,20,ref enable,4);
        }
        sealed class ChoiceRenderer:ToolStripRenderer {
            protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e){
                e.Graphics.Clear(e.ToolStrip.BackColor);
            }
            protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e){
                using(var pen=new Pen(Color.FromArgb(77,83,105)))
                    e.Graphics.DrawRectangle(pen,0,0,e.ToolStrip.Width-1,e.ToolStrip.Height-1);
            }
            protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e){
                var item=(ToolStripMenuItem)e.Item;
                var shade=item.Selected?Color.FromArgb(71,78,120):item.Checked?Color.FromArgb(52,59,91):e.ToolStrip.BackColor;
                using(var fill=new SolidBrush(shade))e.Graphics.FillRectangle(fill,0,0,item.Width,item.Height);
                if(item.Checked){
                    var g=e.Graphics;
                    float scale=item.Height/36f,x=item.Width-23*scale,y=item.Height/2f;
                    g.SmoothingMode=SmoothingMode.AntiAlias;
                    using(var pen=new Pen(Color.FromArgb(177,198,255),2*scale))
                        g.DrawLines(pen,new[]{new PointF(x-5*scale,y),new PointF(x-1*scale,y+4*scale),new PointF(x+6*scale,y-4*scale)});
                }
            }
            protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e){
                int pad=e.Item.Height*2/5;
                TextRenderer.DrawText(e.Graphics,e.Text,e.TextFont,new Rectangle(pad,0,e.Item.Width-pad*4,e.Item.Height),
                    Ink,TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine|TextFormatFlags.EndEllipsis);
            }
        }
        readonly ContextMenuStrip menu=new ContextMenuStrip();
        void LayoutMenu(){
            int pad=WidthAt(4);
            menu.Padding=new Padding(pad);
            menu.MinimumSize=new Size(startup.Width,0);
            foreach(ToolStripMenuItem item in menu.Items){
                item.AutoSize=false;item.Margin=Padding.Empty;
                item.Size=new Size(startup.Width-2*pad,WidthAt(36));
            }
            menu.PerformLayout();
        }
#if LAB
        // Offscreen screenshots must not take keyboard focus or enter the
        // system menu's input loop while pumping animation messages.
        protected override bool ShowWithoutActivation {get{return true;}}
        public void CaptureMenu(string file){
            LayoutMenu();
            menu.Size=menu.GetPreferredSize(Size.Empty);
            using(var image=new Bitmap(menu.Width,menu.Height)){
                menu.DrawToBitmap(image,new Rectangle(Point.Empty,menu.Size));
                image.Save(file,System.Drawing.Imaging.ImageFormat.Png);
                if(image.GetPixel(12,12).R>120)throw new Exception("Dropdown background");
            }
            int index=menu.Items[1].Available?1:2;
            ((ToolStripMenuItem)menu.Items[index]).PerformClick();
            if(selected!=index||!((ToolStripMenuItem)menu.Items[index]).Checked)throw new Exception("Dropdown selection");
        }
#endif
        readonly Button startup=new Button();
        int selected;
        readonly string[] choices={"サインイン時に起動しない","サインイン時にトレイに常駐","サインイン時にウィンドウを開く"};
        void SelectMode(int i){
            selected=i;
            for(int n=0;n<menu.Items.Count;n++)((ToolStripMenuItem)menu.Items[n]).Checked=n==i;
            startup.Text=i<0?"":choices[i];
        }
        readonly Button primary=new Button(), cancel=new Button();
        readonly Font heading=new Font("Yu Gothic UI",17,FontStyle.Bold);
        readonly Font normal=new Font("Yu Gothic UI",10);
        int percent;
        readonly Button toggle=new Button();
        readonly Timer frames=new Timer { Interval=32 };
        readonly System.Diagnostics.Stopwatch time=new System.Diagnostics.Stopwatch();
        readonly MarkMotion mark=new MarkMotion();
        double shown,last;
        bool details;
        TaskCompletionSource<bool> finished;
        readonly bool motionAllowed=SystemInformation.IsMenuAnimationEnabled&&!SystemInformation.HighContrast&&!SystemInformation.TerminalServerSession;
        bool Motion {get{return motionAllowed||!details;}}
        void DisplayMode(){
            amount.Visible=working&&details;
            toggle.AccessibleName=details?"アニメーションを表示":"詳細を表示";
            if(details)amount.Text=(int)shown+" %";
            if(working&&shown<percent&&Motion)frames.Start();else frames.Stop();
            Invalidate();
        }
        void Tick(){
            double now=time.Elapsed.TotalSeconds;
            double elapsed=Math.Max(0,now-last);
            shown=Math.Min(percent,shown+elapsed*Math.Max(10,(percent-shown)*5));
            last=now;
            if(details){
                amount.Text=(int)shown+" %";
                Invalidate(new Rectangle(WidthAt(58),WidthAt(261),WidthAt(404),WidthAt(11)));
            }else if(WindowState!=FormWindowState.Minimized)
                Invalidate(new Rectangle(WidthAt(90),WidthAt(36),WidthAt(340),WidthAt(294)));
            if(shown>=100||WindowState==FormWindowState.Minimized||!Motion){
                frames.Stop();shown=percent;
                if(finished!=null)finished.TrySetResult(true);
            }else if(shown==percent)frames.Stop();
        }
        // Close() also raises UserClosing in WinForms. Only release the
        // guard once the verified launcher has started successfully.
        public void CompleteUpdate(){
            frames.Stop();
            working=false;
            Close();
        }
        public async Task FinishMotion(){
            if(!working||percent<100)return;
            if(!Motion||shown>=100){
                Refresh();await Task.Delay(180);return;
            }
            finished=new TaskCompletionSource<bool>();
            frames.Start();
            await Task.WhenAny(finished.Task,Task.Delay(1500));
            if(!IsDisposed&&working){
                frames.Stop();shown=100;amount.Text="100 %";Refresh();
                await Task.Delay(120);
            }
            finished=null;
        }
        bool working;
        Action action;
        static Color Ink=Color.FromArgb(243,246,255);
        static Color Panel=Color.FromArgb(27,30,35);
        static Color Accent=Color.FromArgb(48,74,104);
        public Window() {
            Text=Program.Product; Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor=Panel; ForeColor=Ink; Font=normal;
            DoubleBuffered=true; FormBorderStyle=FormBorderStyle.FixedSingle;
            MaximizeBox=false; StartPosition=FormStartPosition.CenterScreen;
            ClientSize=new Size(520,432);
            foreach(var item in new[]{title,detail,amount}){
                item.TextAlign=ContentAlignment.MiddleCenter;
                item.BackColor=Panel; Controls.Add(item);
            }
            title.Font=heading; title.SetBounds(14,174,492,42);
            detail.ForeColor=Color.FromArgb(191,198,219); detail.SetBounds(24,218,472,52);
            amount.SetBounds(30,276,460,36);

            menu.Font=normal;menu.ShowImageMargin=false;menu.ShowCheckMargin=false;
            menu.BackColor=Color.FromArgb(36,39,54);menu.ForeColor=Ink;
            menu.Renderer=new ChoiceRenderer();
            for(int i=0;i<choices.Length;i++){
                int index=i;
                menu.Items.Add(choices[i],null,(s,e)=>SelectMode(index));
            }
            startup.ForeColor=Ink;startup.BackColor=Color.FromArgb(44,47,64);
            startup.FlatStyle=FlatStyle.Flat;startup.FlatAppearance.BorderSize=0;
            startup.FlatAppearance.MouseOverBackColor=Color.FromArgb(58,64,86);
            startup.FlatAppearance.MouseDownBackColor=Color.FromArgb(66,73,105);
            startup.TextAlign=ContentAlignment.MiddleLeft;startup.Padding=new Padding(12,0,0,0);
            startup.SetBounds(60,265,400,40);startup.Cursor=Cursors.Hand;
            startup.Click+=(s,e)=>{LayoutMenu();menu.Show(startup,0,startup.Height+WidthAt(3));};
            startup.Paint+=(s,e)=>{
                int x=startup.Width-23,y=startup.Height/2;
                using(var pen=new Pen(Ink,1.6f)){
                    e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
                    e.Graphics.DrawLines(pen,new[]{new Point(x-5,y-2),new Point(x,y+3),new Point(x+5,y-2)});
                }
            };
            startup.Disposed+=(s,e)=>menu.Dispose();
            Controls.Add(startup);
            desktopLink.Text="デスクトップにショートカットを作成";
            desktopLink.Visible=false;desktopLink.ForeColor=Ink;desktopLink.Cursor=Cursors.Hand;
            desktopLink.SetBounds(60,312,400,42);Controls.Add(desktopLink);desktopLink.BringToFront();
            purge.Text="端末登録、ログイン情報、暗号鍵、キャッシュも削除する";
            purge.Visible=false;purge.ForeColor=Ink;purge.Cursor=Cursors.Hand;
            purge.SetBounds(40,274,440,64);Controls.Add(purge);purge.BringToFront();
            foreach(var b in new[]{primary,cancel}){
                b.FlatStyle=FlatStyle.Flat;b.FlatAppearance.BorderSize=0;
                b.Cursor=Cursors.Hand;b.ForeColor=Color.White;
                b.FlatAppearance.MouseOverBackColor=b==primary?Color.FromArgb(58,90,126):Color.FromArgb(54,60,70);
                b.BackColor=b==primary?Accent:Color.FromArgb(41,46,54);
                Controls.Add(b);
            }
            toggle.FlatStyle=FlatStyle.Flat;toggle.FlatAppearance.BorderColor=Color.FromArgb(80,87,105);
            toggle.Parent=this;toggle.BackColor=Color.Transparent;toggle.FlatAppearance.BorderSize=0;
            toggle.FlatAppearance.MouseOverBackColor=toggle.FlatAppearance.MouseDownBackColor=Color.Transparent;
            toggle.SetBounds(147,90,226,188);toggle.Cursor=Cursors.Hand;toggle.Visible=false;
            toggle.Click+=(s,e)=>{
                details=!details;last=time.Elapsed.TotalSeconds;
                if(!Motion){shown=percent;if(finished!=null)finished.TrySetResult(true);}
                DisplayMode();
            };
            Controls.Add(toggle);
            frames.Tick+=(s,e)=>Tick();
            primary.SetBounds(212,354,248,46);cancel.SetBounds(60,354,140,46);
            primary.Click+=(s,e)=>{if(!working&&action!=null)action();};
            cancel.Click+=(s,e)=>Close();
            AcceptButton=primary;CancelButton=cancel;
            FormClosing+=(s,e)=>{if(working&&e.CloseReason==CloseReason.UserClosing)e.Cancel=true;};
            AutoScaleDimensions=new SizeF(96,96);
            AutoScaleMode=AutoScaleMode.Dpi;
        }
        bool updating;
        public void UpdateChoices(){
            updating=true;
#if BETA
            choices[0]="自動でベータ版を確認して通知";
            menu.Items[1].Available=false;
            choices[2]="手動で確認";
#else
            choices[0]="自動取得し、終了・再起動時に更新";
            choices[1]="自動取得し、非操作時に更新";
            choices[2]="手動で更新";
#endif
            for(int i=0;i<choices.Length;i++)menu.Items[i].Text=choices[i];
        }
        public void ApprovalHint(string message){detail.Text=message;}
        public void ApprovalCode(string code){
            amount.Font=heading;
            amount.BackColor=Color.FromArgb(42,48,68);
            amount.ForeColor=Color.FromArgb(210,224,255);
            amount.SetBounds(WidthAt(60),WidthAt(272),WidthAt(400),WidthAt(54));
            amount.Text=code.Substring(0,4)+"   "+code.Substring(4,4);
            amount.Visible=true;
        }
        public bool UpToDate;
        public bool DesktopLink {get{return desktopLink.Checked;}}
        public int Startup {get{return selected;}}
        public void Page(string caption,string message,string button,Action callback,int choice=-1,string back="キャンセル"){
            UpToDate=false;
            amount.Font=normal;amount.BackColor=BackColor;amount.ForeColor=Ink;
            amount.SetBounds(WidthAt(30),WidthAt(276),WidthAt(460),WidthAt(36));
            frames.Stop();time.Reset();toggle.Visible=false;amount.Visible=false;
            bool installing=choice>=0&&!updating;
            title.SetBounds(WidthAt(14),WidthAt(installing?164:174),WidthAt(492),WidthAt(42));
            detail.Top=WidthAt(installing?208:218);
            purge.Visible=false;working=false;title.Text=caption.Replace("Covo ",Program.Product+" ");detail.Text=message;amount.Text="";
            desktopLink.Visible=installing;startup.Visible=choice>=0;
            startup.Top=WidthAt(installing?265:281);SelectMode(choice);detail.Visible=true;
            primary.Visible=button!=null;primary.Text=button;action=callback;
            cancel.Visible=back!=null;cancel.Text=back;
            if(back==null)primary.SetBounds(WidthAt(60),WidthAt(354),WidthAt(400),WidthAt(46));
            else primary.SetBounds(WidthAt(212),WidthAt(354),WidthAt(248),WidthAt(46));
            primary.Top=cancel.Top=WidthAt(installing?366:354);
            if(!ShowWithoutActivation)primary.Focus();
            Invalidate();
        }
        int WidthAt(int value){return (int)Math.Round(value*ClientSize.Width/520.0);}
        public void Progress(string caption,int value){
            if(InvokeRequired){Invoke(new Action<string,int>(Progress),caption,value);return;}
            if(!working){
                last=shown=0;time.Restart();details=!motionAllowed;
                purge.Visible=false;working=true;
                detail.Visible=false;desktopLink.Visible=startup.Visible=primary.Visible=cancel.Visible=false;
                title.SetBounds(WidthAt(14),WidthAt(350),WidthAt(492),WidthAt(42));
                toggle.Visible=true;
            }
            if(!frames.Enabled)last=time.Elapsed.TotalSeconds;
            percent=Math.Max(0,Math.Min(100,value));
            if(value<100||caption=="更新が完了しました")title.Text=caption;
            if(!Motion)shown=percent;
            DisplayMode();
        }
#if LAB
        public void CheckSwitch(){
            bool before=details;
            double level=shown;
            toggle.PerformClick();
            if(details==before||amount.Visible!=details||shown!=level)throw new Exception("progress switch");
            toggle.PerformClick();
            if(details!=before||amount.Visible!=details||shown!=level)throw new Exception("progress return");
        }
        public void Sample(int value,bool gauge){
            details=gauge;Progress(Removing?"アプリを削除中":"インストール中",value);frames.Stop();shown=value;DisplayMode();frames.Stop();
        }
#endif
        protected override void OnPaint(PaintEventArgs e){
            base.OnPaint(e);
            var g=e.Graphics;
            float scale=ClientSize.Width/520f;
            g.ScaleTransform(scale,scale);
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.InterpolationMode=InterpolationMode.HighQualityBicubic;
            var state=g.Save();
            if(working){g.TranslateTransform(260,details?148:186);g.ScaleTransform(1.55f,1.55f);g.TranslateTransform(-260,-94);}
            if(working&&!details)mark.Draw(g,(float)(Removing?100-shown:shown),Motion);
            else mark.Still(g,Removing&&!working,Farewell,UpToDate&&!working,Panel);
            g.Restore(state);
            if(working&&details){
                using(var rail=new SolidBrush(Color.FromArgb(54,59,80)))g.FillRectangle(rail,60,263,400,6);
                if(shown>0)using(var fill=new LinearGradientBrush(new Rectangle(60,263,400,6),Color.FromArgb(65,99,137),Color.FromArgb(169,198,226),0f))
                    g.FillRectangle(fill,60,263,(float)(4*shown),6);
            }
        }
        protected override void Dispose(bool disposing){
            if(disposing){frames.Dispose();mark.Dispose();heading.Dispose();normal.Dispose();}
            base.Dispose(disposing);
        }
    }
}
