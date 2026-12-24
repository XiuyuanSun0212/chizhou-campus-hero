# 池州十一中 · 三维校园游览

基于 Three.js 的池州市第十一中学三维校园漫游：从校门口出发走进校园，到南楼中轴入口进入「初中 4 班」教室；角色支持超人式自由飞行与高速移动，并适配手机触屏。

在线访问：https://xiuyuansun0212.github.io/chizhou-campus-hero/

Unity 6 + URP 高画质版（WebGL）：https://xiuyuansun0212.github.io/chizhou-campus-hero/unity/

## Unity 6 高画质版（`unity/`）

同一校园模型改用 Unity 6 LTS (6000.7.1f1) + URP 构建为 WebGL，带实时阴影、后处理、角色骨骼动画与飞行姿态；键盘 / 鼠标 / 触屏操作与 three.js 版一致，通过页面模板里的 JS 桥接把输入以 `SendMessage` 送入 Unity（不依赖 InputSystem 的焦点与指针锁定状态）。

- `unity/` 目录即 Unity WebGL 构建产物（gzip 压缩，数据包约 78 MB，首次加载需下载约 87 MB）
- 场景与角色沿用同一套校园 / 教室 / 角色素材（FBX + PBR 贴图），经 Unity 批处理脚本导入、合并网格、生成碰撞体与材质

## 操作

| 场景 | 按键 | 作用 |
| --- | --- | --- |
| 通用 | `W` `A` `S` `D` | 移动（飞行时 `W`/`S` 沿视线爬升 / 俯冲） |
| 通用 | 鼠标 | 环视 |
| 通用 | `Shift` | 奔跑 / 飞行加速（最高 30 m/s） |
| 通用 | `空格` | 跳跃 / 飞行上升 |
| 校园 | `F` | 起飞 / 降落（也可触地自动降落） |
| 校园 | `C` | 飞行下降 |
| 通用 | `E` | 进出「初中 4 班」教室 |
| 通用 | `Esc` | 暂停 / 释放鼠标 |

手机端：左下虚拟摇杆移动，拖动画面环视，右下按钮为 跳 / 加速（按住）/ 起飞·降落 / 互动，飞行时出现 升 / 降 按钮；移动端自动降低渲染分辨率与阴影规格，关闭 GTAO 并保留 Bloom。

## 本地运行

浏览器直接打开 `file://` 无法加载模块与资源，请双击 `启动游览.cmd`（或在本目录执行 `python -m http.server 8765`），然后访问 <http://127.0.0.1:8765/>。

## 目录

- `index.html` — 页面、HUD、开始面板与触屏控件
- `js/main.js` — 场景加载、物理（行走 / 飞行 / 碰撞）、相机、触屏与画质自适应
- `js/hero.js` — 角色装配、动画混合、超人飞行姿态与 Verlet 布料披风
- `js/cinematic.js` — 材质程序化细节、IBL、GTAO、Bloom 与调色
- `assets/` — 校园 / 教室 / 地面模型、HDRI 天空、贴图与角色模型
- `lib/` — Three.js r170 与 three-mesh-bvh
- `tools/` — 模型导出与压缩脚本

## 素材说明

- 角色模型：three.js 官方示例 `Soldier.glb`（Mixamo Vanguard 装甲角色，MIT 许可），运行时重新着色并附加程序化红色披风
- 场景：由 Blender 导出的校园与教室模型（`chizhou-no11-film.blend`）
- 渲染库：three.js r170（MIT）、three-mesh-bvh（MIT）
