/**
 * dsh-voice-autosend —— 宿主半边。
 *
 * 录音、VAD、转写、插入和发送全部发生在浏览器里：转写走的是语音输入 Bundle 已经
 * 挂载好的 `remote.speech` 服务，所以宿主侧不需要任何逻辑，只留一个空 apply。
 */
export function apply() {}
