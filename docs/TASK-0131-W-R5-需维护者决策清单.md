# TASK-0131 W-R5 需维护者决策清单

TASK-0131 · W-R5 · 2026-12-14 · 基线 `main @ 9c7e31fd04f4573d30f5305d5bf028a4a023e385`。

> 执行会话已完成可执行部分（D-07b 与 D-08 已修并复跑）。下面两项不能由执行会话单方面结案：D-04 的“免修结案”需要接受证据前提，D-07a 的符号链接能力需要管理员授权或书面豁免。证据见 [TASK-0131 W-R5 载荷与环境裁定三件：结论与证据](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)。

## 1. 决策请求

| 编号 | 决策点 | 选项 | 证据 | 执行会话建议 |
| --- | --- | --- | --- | --- |
| **D-04** | `niubash-consumer` 的 `awk` 127 是否按“非打包缺陷、免修结案”处理 | **A. 接受免修结案**：以 0108 冻结归档的受控干净复跑（consumer 1/1、security-host 11/11，两次）与安装后 `awk` 路径探针为准，不修改打包/face/载荷映射；**B. 维持 D-04 开启**：要求复现 0124 当时的载荷状态（需当时 prepared 树的留存证据）后才解除，期间按发布阻断候选处理 | [证据记录 §2](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)：0124 stderr 与“`awk.exe` 存在但 `opt/gawk` 不可用”的故障签名逐字相同；干净载荷无法复现；stage / tarball / 安装树 / prepared 树均有完整 pin 清单校验 | **A**。B 会要求一份本任务无法取得的现场证据；若选 B，应只把它列为“未闭环风险”而不是发布阻断（因为无干净复现） |
| **D-07a** | 无符号链接能力环境里的 `settings-wizard` 符号链接检查如何处置 | **A. 授权能力后复跑**：由管理员在发布门禁镜像开启 Developer Mode，或给测试账户授予 `SeCreateSymbolicLinkPrivilege`，然后以 `SYMLINK_OK` + `settings-wizard` 17/17 作为解除判据；**B. 书面豁免该条检查**：不改测试、不加 skip、不放宽断言，套件在该环境继续 16/17，并在门禁/发布记录中把它列为已知环境项（不按通过计） | [证据记录 §3.1](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)：`EPERM/-4048`；Developer Mode 值不存在；`HKLM` 写入 `Access is denied.`；中完整性、Administrators deny only、无 `SeCreateSymbolicLinkPrivilege`。授权方法见 [TASK-0109 §5](TASK-0109-符号链接能力检测与授权记录.md) | **A（若门禁镜像受控）**；否则 **B**。本机没有管理员通道，执行会话不能完成 A，也不能自行默认通过。若选 B，请在发布说明/门禁配置中写明“该检查为环境豁免”，并保留断言原样 |
| **D-08** | `wsl-prepare-merge` 的 TEMP 盘符假设 | 无需裁定：已按“修测试夹具、不改产品”闭环 | [证据记录 §4](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)：TEMP 在 D: 与 C: 均 3/3 | 接受已落盘的夹具修复 |
| **D-07b** | `failed` / `unavailable` 双方言断言 | 无需裁定：已修并复跑 | [证据记录 §3.2](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)：`settings-wizard` 16/17（仅符号链接）、`settings-wizard-ui` 5/5 | 接受已落盘的代码与断言修复 |

## 2. 若选 D-07a=A 的授权与验收

以下任一方案都需要**提升的**管理员会话；执行会话没有可用的 UAC 桌面同意通道，未尝试提权绕过（详见 TASK-0109 §4–§5）：

```powershell
# 方案 1（推荐，机器级、立即生效、回退即删一个值）
reg add "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock" /v AllowDevelopmentWithoutDevLicense /t REG_DWORD /d 1 /f

# 方案 2（账户级、需重新登录）
secedit /export /cfg "$env:TEMP\secpol-before.inf" /areas USER_RIGHTS
# 在导出文件中给 SeCreateSymbolicLinkPrivilege 追加测试账户 SID，再：
secedit /configure /db "$env:TEMP\secpol.sdb" /cfg "$env:TEMP\secpol-after.inf" /areas USER_RIGHTS
```

授权后的验收判据（非管理员会话即可）：

```console
PS> node -e "const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const r=fs.mkdtempSync(path.join(os.tmpdir(),'sym-'));fs.mkdirSync(path.join(r,'t'));fs.symlinkSync(path.join(r,'t'),path.join(r,'l'),'dir');console.log('SYMLINK_OK');fs.rmSync(r,{recursive:true,force:true})"
SYMLINK_OK

PS> node test/run.mjs settings-wizard
# 期望 exit 0：settings-wizard 17/17、settings-wizard-ui 5/5
```

## 3. 若选 D-07a=B 的书面口径

- `test/settings-wizard.test.mjs:208` 的用例、`fs.symlinkSync(..., 'dir')` 与三条断言全部保持原样；**不添加** `note:`/能力 skip，不改成 junction。
- 门禁读数按“1 个已知环境失败”记录：`settings-wizard` 16/17，而不是“通过”；发布说明/门禁报告不得把它计入通过数。
- 解除条件：任何一次获得 `SYMLINK_OK` 的环境复跑达到 17/17，即自动撤销该豁免。

## 4. 若选 D-04=B 的最小补证要求

若维护者不接受 A，建议只要求以下一条，而不是重新全量：

1. 在出现 `winuxcmd: command not found: awk` 的运行里，**先**复制 `DSH_HOME/dsh-ops/shells/niubash-prepared/<hash>` 整棵树与 `winuxcmd/dev` 状态，再让清理逻辑继续；
2. 用同一份冻结归档重新 stage 后复跑 `node test/run.mjs niubash-consumer`，确认是否仍能复现。

本任务已证明：干净归档 → stage → 打包 → 安装 → prepare 的链路完整，`awk` 解析到 prepared `winuxcmd/usr/bin/awk.exe`；见 [证据记录 §2](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)。
