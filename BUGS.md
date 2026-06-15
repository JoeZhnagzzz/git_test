# BUGS.md

## 已知问题

### [已修复] stop() suspend 导致下一轮录音 preBuffer 变冷

- **发现时间**：2026-06-10
- **严重程度**：中（导致第二轮开始的前几个字丢失）
- **根因**：`stop()` 延迟 150ms 后调用 `ctx.suspend()` 挂起 AudioContext，onaudioprocess 停止回调。下一轮会话开始时 AudioContext 仍处于 suspended 状态，`start()` 只给 50ms 时间恢复，preBuffer 几乎全空，用户前几个字丢失。
- **修复**：移除 `stop()` 中的 `ctx.suspend()` 调用。AudioContext 保持 running 状态，ScriptProcessor 持续产生回调填充 preBuffer 环形缓冲。下一轮 `start()` 可以立即 flush 完整的 preBuffer（~1024ms 音频）。不再需要 150ms 延迟或 50ms 预热。
- **注意**：这意味着从 `prepare()` 之后麦克风 stream track 一直 live，Windows 系统托盘会显示麦克风图标。这是确保即时响应和避免吞字的必要代价。
- **状态**：已修复（2026-06-10），`tsc --noEmit` 通过

### [已修复] ACK 阻塞导致连接每次都 5 秒超时

- **发现时间**：2026-06-10
- **严重程度**：致命（连接完全不可用）
- **根因**：上一轮添加的 `connect()` ACK 等待逻辑中，V3 协议服务端不对 init request 回 ACK（只对 audio chunk 回），导致每次都走 5 秒超时
- **修复**：移除 ACK 阻塞等待，恢复发送 init request 后立即 emit 'listening'
- **状态**：已修复（2026-06-10），`tsc --noEmit` 通过

### [已修复] 中文语音无法识别

- **发现时间**：2026-06-10
- **严重程度**：高
- **根因**：`buildInitRequest()` 的 init payload 缺少 `language` 字段
- **修复**：添加 `language: 'zh-CN'` 到 init request 的 request 对象
- **状态**：已修复（2026-06-10）

### [已修复] preBuffer 脏数据导致下轮吞字

- **发现时间**：2026-06-10
- **严重程度**：中
- **根因**：(1) `stop()` 不清理 preBuffer → 旧音频混入下轮 flush (2) preBuffer 只有 4 chunks (512ms) 容量不够
- **修复**：`stop()` 中 `this.preBuffer.length = 0`；preBuffer 容量 4→8 chunks
- **状态**：已修复（2026-06-10）

### [已修复] ASR 完全无转录输出（音频序列化标志错误）

- **发现时间**：2026-06-08
- **严重程度**：致命（核心功能完全不可用）
- **复现步骤**：
  1. 按住 Right Alt 键
  2. 说话
  3. 浮动窗口无任何转录文字显示
- **根因分析**：
  - `volcengine-client.ts` `buildAudioRequest()` 中二进制协议 header byte 2 serialization 字段被设为 `SERIAL_JSON (0b0001)`
  - 音频 payload 是 raw PCM 字节，而非 JSON
  - 火山引擎 V3 BigModel 协议规定 `MSG_AUDIO_ONLY_REQUEST` 的 serialization 应为 `SERIAL_NONE (0b0000)`
  - 服务器尝试将 PCM 字节作为 JSON 解析，静默失败，零转录输出
- **修复方案**：
  - 新增 `PROTOCOL.SERIAL_NONE = 0b0000` 常量
  - `buildAudioRequest()` 中 serialization 从 `SERIAL_JSON` 改为 `SERIAL_NONE`
  - `connect()` 中等待服务器 ACK 确认 ASR 引擎就绪后再发送音频
  - 增强 `handleMessage()` 日志：原始消息 hex、ACK emit、structured dispatch
  - 增强 `parseResponse()` 错误解析：JSON 错误提取、gzip 解压异常保护
- **状态**：已修复（2026-06-08），`tsc --noEmit` 通过，待真机测试验证

### [已修复] 长按实时听写前几个字丢失

- **发现时间**：2026-06-08
- **严重程度**：高（影响核心功能）
- **复现步骤**：
  1. 按住 Right Alt 键
  2. 立即开始说话
  3. 浮动窗口中前几个字符无法显示
- **根因分析**：
  - 音频采集链路存在多重延迟叠加：
    1. KeyboardService 250ms 长按判定阈值
    2. WebSocket 连接建立时间
    3. AudioContext 从 suspend 恢复到 onaudioprocess 产生回调的延迟
    4. ScriptProcessorNode bufferSize=2048 需要 128ms 才会触发首次 onaudioprocess
  - 用户在 ASR 连接就绪前就开始说话，此时 AudioContext 处于 suspend 状态，onaudioprocess 不触发，音频数据完全未被采集
- **修复方案**：
  - 在 AudioRecorder 中增加预缓冲（preBuffer）机制
  - 页面加载时 prepare() 后立即 warmup() 恢复 AudioContext
  - onaudioprocess 持续运行，未录音时数据存入环形预缓冲区
  - start() 时先冲洗预缓冲区再开始实时发送
- **状态**：已修复，已验证（2026-06-08）
  - 新增 preBuffer 环形缓冲（max 4 chunks, 512ms）
  - prepare() 后立即 warmup() 恢复 AudioContext
  - start() 时先冲洗 preBuffer 再开始实时录音
  - 保持 doPrepare() 中的 suspend() 不变，兼容 Windows
  - 测试：3轮实时听写均完整识别（test data: "123456", "1234567", "1234"）
  - 日志确认 preBuffer flush 正常工作（首轮 7 chunks 在 WebSocket 连接期间缓存并冲洗）

### [已修复] 偶尔最后一个字丢失

- **发现时间**：2026-06-08
- **严重程度**：中
- **复现步骤**：
  1. 按住 Right Alt 说话
  2. 松开 Right Alt 结束录音
  3. 偶尔最后一个字符未显示
- **根因分析**：
  - stop() 中立即设置 isRecording=false 并 suspend AudioContext
  - 最后一批音频数据可能还在 ScriptProcessor 缓冲区中，未被 onaudioprocess 处理
  - suspend 在最后一批数据被回调之前生效，导致该帧丢弃
- **修复方案**：
  - stop() 中延迟 150ms 再 suspend（给最后一帧足够时间触发 onaudioprocess）
- **状态**：已修复，已验证（2026-06-08）
