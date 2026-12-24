# 离线 Niubash 轻量入口候选

这是一个**离线、未发布的候选布局**，不是正式默认构建。正式 stage（`npm run stage:niubash`）、随包
运行时、清单、发布 pin、默认构建与 CI 均不变；原有安装树与打包检查仍然拒绝此布局。

## 产物

候选中保留全部 164 个冻结的上游成员（含 `winuxcmd.exe`、`env.exe` 与 gawk 条目），只把现有的
176 个生成 argv0 入口（`NIUBASH_GENERATED_FACES`）替换为已复核的 109568 字节启动器产物。每个入口都是
独立的启动器文件，不会为补充入口物化大块的 `winuxcmd.exe` 副本。候选目录还带一份 `provenance.json`
收据，重述完整的 340 项候选清单；收据只作描述，绝不授权任何字节。

组装入口把仓库中真实的 `native/niubash-launcher/launcher.cpp` 与显式本地启动器文件一起交给
`verifyLauncherCandidate` 校验；冻结归档在任何写入之前由现有归档读取器校验。校验失败会在创建目标之前
停止。

## 离线命令

在仓库根目录、完成常规构建（`npm run build`）使 `lib/` 存在之后执行。归档与启动器都是显式本地路径，
没有下载、默认路径或回退。目标的父目录必须已存在，目标目录本身必须是全新的。

```console
node scripts/lib/build/niubash-candidate.mjs stage \
  --archive <指向 niubash-v1.5.8-win-x64.tar.gz 的绝对路径> \
  --launcher <指向已复核 launcher.exe 的绝对路径> \
  --target <正式输出之外的新候选目录>

node scripts/lib/build/niubash-candidate.mjs verify-tree --tree <候选目录>
node scripts/lib/build/niubash-candidate.mjs verify-tarball --tarball <候选包 .tgz>
```

已复核启动器不入库，因此真实输入回归套件需要同时提供 `DSH_OPS_NIUBASH_ARCHIVE` 与
`DSH_OPS_NIUBASH_LAUNCHER`；缺少任一项时会明确提示并且不宣称候选已通过验证：

```console
node test/run.mjs niubash-candidate
```

`verify-tarball` 期望 npm 包布局（`package/runtime/win32-x64/niubash/...`）；打包仍是独立步骤，不由本入口执行。

## 边界

- 组装入口拒绝已存在的目标、目标或其祖先为链接、文件系统根目录，以及位于 `dist/stage` 或
  `runtime/win32-x64/niubash` 内的目标；不覆盖、不递归删除，失败后保留新建目录供检查而不是自行修复。
- 候选校验复核全部 340 个成员与收据：164 个上游成员逐项固定到冻结清单，176 个补充入口固定到候选产物的
  SHA-256 与大小；缺失、多余、链接、错放、篡改与正式/候选混合布局都会被拒绝。正式发布检查不放宽。
- 此候选不是发布 pin（`pinned: false`），不登记到 `dsh-plugin.json`，也不进入运行时选择；不添加自动探测、
  回退或安装钩子。正式发布采用此布局仍须另行决定并变更信任模型。
- 离线入口只校验字节与布局，不执行启动器或载荷，也不运行 `npm pack`。启动器产物、候选组装、打包与执行
  待合入后在测试区统一开展。
