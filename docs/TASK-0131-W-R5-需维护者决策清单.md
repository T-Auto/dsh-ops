# TASK-0131 W-R5 需维护者决策清单（裁定已收到）

TASK-0131 · W-R5 · 2026-12-14 · 基线 `main @ 9c7e31fd04f4573d30f5305d5bf028a4a023e385`。

> **2026-12-14 维护者已裁定**：D-04 接受“免修结案”，附四项硬条件；D-07a 选 **B（书面豁免）**。D-07b 与 D-08 已修，无需裁定。裁定原文见 [证据记录 §7.1](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)；D-04 的硬条件见同文 §2.5，D-07a 的豁免记录见 §3.3。

## 1. 裁定结果

| 编号 | 裁定 | 落地 |
| --- | --- | --- |
| **D-04** | **A. 接受免修结案**，硬条件：① 受控干净载荷的 SHA-256 与来源（0108 冻结归档）；② 复跑次数与退出码；③ 与 0124 复现环境的关键差异假设；④ “未来任何复现立即重新立案”声明。不得只写“无法复现” | [证据记录 §2.5](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)：§2.5.1 摘要与来源，§2.5.2 两次复跑 + 探针退出码，§2.5.3 H1–H3 差异假设，§2.5.4 重新立案声明 |
| **D-07a** | **B. 书面豁免**：断言一字不动，套件保持 16/17 真实结果、不按通过计；豁免记录写明 `EPERM` 根因、所需 `SeCreateSymbolicLinkPrivilege`/Developer Mode、A 路线手动步骤；发布说明作为已知环境限制单列 | [证据记录 §3.3](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)（豁免记录）、[§7.2](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)（中英发布说明条目） |
| **D-07b** | 无需裁定（已修） | `failed`/`unavailable` 区分 + 5 种注册表形状覆盖；`settings-wizard` 16/17（仅符号链接）、`settings-wizard-ui` 5/5 |
| **D-08** | 无需裁定（已修） | 盘符顺序与 `/mnt/<drive>` 从临时根推导；TEMP 在 D: 与 C: 均 3/3 |

## 2. 原始决策请求与选项（决策过程记录）

| 编号 | 决策点 | 选项 | 证据 | 最终选择 |
| --- | --- | --- | --- | --- |
| **D-04** | `niubash-consumer` 的 `awk` 127 是否按“非打包缺陷、免修结案”处理 | A. 接受免修结案；B. 维持 D-04 开启，要求复现 0124 当时的载荷状态后才解除 | [证据记录 §2](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)：0124 stderr 与“`awk.exe` 存在但 `opt/gawk` 不可用”的故障签名逐字相同；干净载荷无法复现；stage / tarball / 安装树 / prepared 树均有完整 pin 清单校验 | **A**（附 §2.5 四项硬条件） |
| **D-07a** | 无符号链接能力环境里的 `settings-wizard` 符号链接检查如何处置 | A. 授权能力后复跑（`SYMLINK_OK` + 17/17 作为解除判据）；B. 书面豁免该条检查（不改测试、不加 skip、16/17 不按通过计） | [证据记录 §3.1](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)：`EPERM/-4048`；Developer Mode 值不存在；`HKLM` 写入 `Access is denied.`；中完整性、Administrators deny only、无 `SeCreateSymbolicLinkPrivilege` | **B**；A 作为解除路线保留（见 §4） |

## 3. D-07a=B 的书面口径（生效中）

- `test/settings-wizard.test.mjs:208` 的用例、`fs.symlinkSync(..., 'dir')` 与三条断言全部保持原样；**不添加** `note:`/能力 skip，不改成 junction。
- 门禁读数按“1 个已知环境失败”记录：`settings-wizard` 16/17，而不是“通过”；发布说明中作为已知环境限制单列（文案见 [证据记录 §7.2](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)）。
- 解除条件：任何一次获得 `SYMLINK_OK` 的环境复跑达到 17/17，即自动撤销该豁免。
- EPERM 根因：进程令牌无 `SeCreateSymbolicLinkPrivilege`；Developer Mode（`HKLM\…\AppModelUnlock\AllowDevelopmentWithoutDevLicense`）未启用；`fsutil` 的 local-to-local 符号链接策略已启用，因此不是策略拦截；进程中完整性、Administrators 为 deny only，`HKLM` 写入 `Access is denied.`。

## 4. D-07a=A 的授权与验收（保留为解除路线）

以下任一方案都需要**提升的**管理员会话；执行会话没有可用的 UAC 桌面同意通道，未尝试提权绕过（详见 [TASK-0109 §4–§5](TASK-0109-符号链接能力检测与授权记录.md)）：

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

达到 17/17 后，从门禁/发布记录中删除该已知限制，并撤销本豁免。

## 5. D-04 未来复现的重新立案条件

**声明：未来任何环境、批次或发布门禁中再次出现 `winuxcmd: command not found: awk`（或 `niubash-consumer` 非 0），立即重新立案，不沿用本次结案。** 重新立案时必须先保存：

1. `DSH_HOME/dsh-ops/shells/niubash-prepared/<hash>` 完整树与 `winuxcmd/dev` 状态；
2. `runtime/win32-x64/niubash` staged 树、当轮 tarball、`DSH_HOME`、实际 `TEMP`/`TMP`；
3. 杀软/EDR 事件与相关句柄/锁信息；
4. 用同一份 0108 冻结归档重新 stage 后复跑 `node test/run.mjs niubash-consumer`，确认是否仍能复现。

本任务已证明：干净归档 → stage → 打包 → 安装 → prepare 的链路完整，`awk` 解析到 prepared `winuxcmd/usr/bin/awk.exe`；见 [证据记录 §2](TASK-0131-W-R5-载荷与环境裁定-证据记录.md)。
