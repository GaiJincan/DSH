/**
 * dsh-native-notify —— 宿主半边。
 *
 * 这个插件不做任何宿主侧工作：它监听的全部是浏览器里已有的客户端状态
 * （`ctx.uiSession.sessionStatus`、`ctx.jobs.state`、`ctx.sessions.list`），
 * 再用浏览器的 Notification API 弹 macOS 原生通知，所以宿主这里留空。
 */
export function apply() {}
