/**
 * Maps Supabase Auth error codes/messages into clear, user-friendly Chinese messages.
 */
export function formatAuthErrorZh(
  input: { code?: string | null; message?: string | null } | Error | string | null | undefined
): string {
  if (!input) {
    return "认证操作失败，请稍后重试。";
  }

  const code =
    typeof input === "object" && "code" in input && typeof input.code === "string"
      ? input.code.toLowerCase()
      : "";
  const rawMessage =
    typeof input === "string"
      ? input
      : input instanceof Error
        ? input.message
        : typeof input.message === "string"
          ? input.message
          : "";
  const lower = `${code} ${rawMessage}`.toLowerCase();

  if (
    lower.includes("account_disabled") ||
    lower.includes("user_banned") ||
    lower.includes("user is banned") ||
    lower.includes("banned")
  ) {
    return "该账号已被管理员停用，无法登录或继续使用受保护功能。如需恢复请联系管理员。";
  }

  if (
    lower.includes("otp_expired") ||
    lower.includes("expired") ||
    lower.includes("invalid or has expired")
  ) {
    return "验证或重置链接已失效或已使用，请重新发送邮件后再试。";
  }

  if (
    lower.includes("access_denied") ||
    lower.includes("invalid_token") ||
    lower.includes("token_not_found") ||
    lower.includes("flow_state_not_found") ||
    lower.includes("pkce")
  ) {
    return "认证链接无效、已过期或已在其他会话中使用，请重新发起操作。";
  }

  if (lower.includes("email_not_confirmed") || lower.includes("email not confirmed")) {
    return "该邮箱尚未完成验证，请先查收验证邮件，或点击下方「重发验证邮件」。";
  }

  if (
    lower.includes("invalid_credentials") ||
    lower.includes("invalid login credentials")
  ) {
    return "邮箱或密码不正确，请核对后重试。";
  }

  if (
    lower.includes("email_already_registered") ||
    lower.includes("user_already_exists") ||
    lower.includes("email_exists") ||
    lower.includes("already been registered") ||
    lower.includes("already registered")
  ) {
    return "该邮箱已注册账号，请直接登录已有账号（系统不会自动合并或覆盖当前访客项目）。";
  }

  if (
    lower.includes("over_email_send_rate_limit") ||
    lower.includes("rate limit") ||
    lower.includes("too many requests") ||
    lower.includes("email rate limit exceeded")
  ) {
    return "邮件发送过于频繁，请稍候 1 分钟后再试。";
  }

  if (
    lower.includes("smtp") ||
    lower.includes("error sending") ||
    lower.includes("unexpected_failure") ||
    lower.includes("mail")
  ) {
    return "认证邮件发送失败，请检查发件 SMTP 配置或稍后重试。";
  }

  if (
    lower.includes("weak_password") ||
    lower.includes("password should be at least")
  ) {
    return "密码长度至少需要 8 位字符，请重新设置更安全的密码。";
  }

  if (lower.includes("same_password") || lower.includes("different from the old password")) {
    return "新密码不能与原密码相同，请更换新密码。";
  }

  if (
    lower.includes("invalid_email") ||
    lower.includes("email_address_invalid") ||
    lower.includes("unable to validate email")
  ) {
    return "邮箱格式不正确或当前测试域名暂不支持发信，请输入有效的真实电子邮箱地址。";
  }

  return rawMessage || "认证操作失败，请稍后重试。";
}
