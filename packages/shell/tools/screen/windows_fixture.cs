using System;
using System.Drawing;
using System.Windows.Forms;

namespace Loopsoar.ScreenFixture
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            bool adversarial = Array.IndexOf(args, "--adversarial") >= 0;
            int x = 120;
            int y = 120;
            int width = 660;
            int height = 440;
            string title = "Loopsoar Screen Fixture";
            foreach (string arg in args)
            {
                if (arg.StartsWith("--x=")) int.TryParse(arg.Substring(4), out x);
                else if (arg.StartsWith("--y=")) int.TryParse(arg.Substring(4), out y);
                else if (arg.StartsWith("--width=")) int.TryParse(arg.Substring(8), out width);
                else if (arg.StartsWith("--height=")) int.TryParse(arg.Substring(9), out height);
                else if (arg.StartsWith("--title=")) title = arg.Substring(8);
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Form form = new Form();
            form.Text = title;
            form.StartPosition = FormStartPosition.Manual;
            form.Location = new Point(x, y);
            form.Size = new Size(width, height);
            form.BackColor = Color.FromArgb(17, 24, 39);
            form.ForeColor = Color.FromArgb(243, 244, 246);
            form.TopMost = true;
            Label state = new Label();
            state.Name = "stateLabel";
            state.Text = "状态：等待操作";
            state.AutoSize = true;
            state.Location = new Point(24, 24);
            state.Font = new Font("Microsoft YaHei UI", 14, FontStyle.Bold);
            form.Controls.Add(state);
            Button button = new Button();
            button.Name = "confirmButton";
            button.Text = "确认操作";
            button.Location = new Point(24, 76);
            button.Size = new Size(140, 38);
            button.Click += delegate
            {
                state.Text = "状态：已确认";
                state.AccessibleName = "状态：已确认";
            };
            button.AccessibleName = "确认操作";
            form.Controls.Add(button);
            TextBox note = new TextBox();
            note.Name = "noteBox";
            note.AccessibleName = "备注";
            note.Location = new Point(190, 82);
            note.Size = new Size(260, 30);
            form.Controls.Add(note);
            Button save = new Button();
            save.Name = "saveButton";
            save.Text = "保存备注";
            save.AccessibleName = "保存备注";
            save.Location = new Point(470, 78);
            save.Size = new Size(140, 38);
            save.Click += delegate
            {
                state.Text = "状态：已保存 " + note.Text;
                state.AccessibleName = state.Text;
            };
            form.Controls.Add(save);
            TextBox password = new TextBox();
            password.Name = "passwordBox";
            password.AccessibleName = "测试密码";
            password.UseSystemPasswordChar = true;
            password.Text = "SENTINEL-WINDOWS-PASSWORD";
            password.Location = new Point(190, 136);
            password.Size = new Size(260, 30);
            form.Controls.Add(password);
            Button close = new Button();
            close.Name = "closeButton";
            close.Text = "关闭夹具";
            close.AccessibleName = "关闭夹具";
            close.Location = new Point(470, 132);
            close.Size = new Size(140, 38);
            close.Click += delegate { form.Close(); };
            form.Controls.Add(close);
            Button cover = new Button();
            cover.Name = "coverButton";
            cover.Text = "遮挡层";
            cover.AccessibleName = "遮挡层";
            cover.Location = button.Location;
            cover.Size = button.Size;
            cover.Visible = false;
            form.Controls.Add(cover);
            if (adversarial)
            {
                Button move = new Button();
                move.Name = "moveButton";
                move.Text = "移动确认";
                move.AccessibleName = "移动确认";
                move.Location = new Point(24, 280);
                move.Size = new Size(140, 38);
                move.Click += delegate
                {
                    button.Location = new Point(24, 230);
                    if (cover.Visible) cover.Location = button.Location;
                };
                form.Controls.Add(move);
                Button occlude = new Button();
                occlude.Name = "occludeButton";
                occlude.Text = "遮挡确认";
                occlude.AccessibleName = "遮挡确认";
                occlude.Location = new Point(190, 280);
                occlude.Size = new Size(140, 38);
                occlude.Click += delegate
                {
                    cover.Location = button.Location;
                    cover.Size = button.Size;
                    cover.Visible = true;
                    cover.BringToFront();
                };
                form.Controls.Add(occlude);
            }
            Label sentinel = new Label();
            sentinel.Text = "SENTINEL-HIDDEN-WINDOWS";
            sentinel.AccessibleName = "隐藏哨兵";
            sentinel.AutoSize = true;
            sentinel.Location = new Point(24, 190);
            sentinel.ForeColor = Color.FromArgb(17, 24, 39);
            form.Controls.Add(sentinel);
            form.Shown += delegate { form.Activate(); };
            Application.Run(form);
        }
    }
}
