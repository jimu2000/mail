import { Context } from "hono";

import { getJsonSetting, normalizeAddressDomain } from "../utils";
import { sendMailToTelegram } from "../telegram_api";
import { auto_reply } from "./auto_reply";
import { isBlocked } from "./black_list";
import { triggerWebhook, triggerAnotherWorker } from "../common";
import { commonParseMail } from "../utils/mail_parser";
import { check_if_junk_mail } from "./check_junk";
import { remove_attachment_if_need } from "./check_attachment";
import { extractEmailInfo } from "../mail_ai_processing/ai_extract";
import { extractCode, joinSubjectAndBody } from "../mail_ai_processing/extract_code";
import { extractAuthLink } from "../mail_ai_processing/extract_link";
import { forwardEmail } from "./forward";
import { EmailRuleSettings } from "../models";
import { CONSTANTS } from "../constants";
import { deleteRawMail, storeRawMail } from "./storage";
import { commentMailSource } from "./comment_mail_policy";
import { dispatchPush } from "../push";
import { settingsToEnv } from "../push/settings";


// Source label for Bark titles, from sender/subject: known brands
// first (Oracle -> 甲骨文), else sender display name, else domain.
function barkSourceLabel(from: string, subject: string): string {
    const hay = `${from} ${subject}`.toLowerCase();
    const brands: [RegExp, string][] = [
        [/oracle/, "甲骨文"], [/linux\.?do|linuxdo/, "LinuxDO"],
        [/microsoft|outlook|live\.com/, "微软"], [/google|gmail/, "谷歌"],
        [/github/, "GitHub"], [/cloudflare/, "Cloudflare"],
        [/telegram/, "Telegram"], [/apple/, "Apple"],
        [/amazon|aws/, "亚马逊"], [/openai|chatgpt/, "OpenAI"],
        [/anthropic|claude/, "Claude"], [/discord/, "Discord"],
        [/twitter|x\.com/, "X"], [/facebook|meta/, "Meta"],
        [/instagram/, "Instagram"], [/paypal/, "PayPal"],
        [/netflix/, "Netflix"], [/spotify/, "Spotify"],
        [/docker/, "Docker"], [/gitlab/, "GitLab"],
        [/digitalocean/, "DigitalOcean"], [/vultr/, "Vultr"],
        [/hetzner/, "Hetzner"], [/aliyun|alibaba/, "阿里云"],
        [/tencent/, "腾讯"], [/baidu/, "百度"],
    ];
    for (const [re, label] of brands) if (re.test(hay)) return label;
    const name = from.replace(/<[^>]*>/g, "").replace(/["']/g, "").trim();
    if (name && !name.includes("@") && name.length <= 24) return name;
    const domain = (from.match(/@([a-z0-9.-]+)/i)?.[1] || "").toLowerCase();
    const parts = domain.split(".").filter(Boolean);
    const core = parts.length >= 2 ? parts[parts.length - 2] : parts[0] || "";
    if (core && !["gmail","outlook","hotmail","yahoo","qq","163","126"].includes(core))
        return core.charAt(0).toUpperCase() + core.slice(1);
    return "";
}

// Code/link push via pluggable channels (Bark encrypted default).
async function sendBark(
    env: Bindings, from: string, toAddress: string,
    subject: string, bodyText: string, aiExtractResult: unknown
): Promise<void> {
    // Comment-notification mail only pushes "new comment"; never
    // classify its links/codes as registration (double-push bug).
    if (commentMailSource(from)) return;
    const extract = aiExtractResult as { type?: string, result?: string } | null;
    const code = (extract?.type === "auth_code" && extract?.result)
        ? extract.result
        : extractCode(joinSubjectAndBody(subject, bodyText));
    const link = code ? null : ((extract?.type === "auth_link" && extract?.result)
        ? extract.result
        : extractAuthLink(subject, bodyText));
    if (!code && !link) return;
    const source = barkSourceLabel(from, subject);
    await dispatchPush(settingsToEnv(await getJsonSetting({ env } as never, CONSTANTS.PUSH_SETTINGS_KEY), env as never) as never, {
        kind: link ? "link" : "code",
        title: link ? (source ? `${source}注册链接` : "注册链接")
            : (source ? `${source}验证码 ${code}` : `验证码 ${code}`),
        body: link ? "长按通知复制链接" : "长按通知复制验证码",
        copy: (link || code) as string, group: "temp-mail",
        dedupKey: `${toAddress}|${from}|${code || link}`,
    });
}


// GitHub/YouTube comment mail: Bark always + wake hub (mail-wake).
async function notifyCommentMail(env: Bindings, from: string,
    toAddress: string, subject: string, messageId: string): Promise<void> {
    const t = toAddress.toLowerCase();
    const src = commentMailSource(from);
    if (!src) return;
    const e = env as unknown as Record<string, string>;
    try {
        await dispatchPush(env as never, {
            kind: "comment", title: `${src} 新评论`,
            body: subject.slice(0, 120), group: "mail-wake",
            dedupKey: `comment|${messageId || subject}|${t}`,
        });
    } catch (err) { console.error("comment push error", err); }
    // Hub wake (HMAC scoped, owner token never in Cloudflare)
    try {
        if (!e.MAIL_WAKE_SECRET) return;
        const body = JSON.stringify({ subject: subject.slice(0, 200),
            from, to: toAddress, message_id: messageId || `${Date.now()}@${t}` });
        const enc = new TextEncoder();
        const key = await crypto.subtle.importKey("raw",
            enc.encode(e.MAIL_WAKE_SECRET),
            { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        const mac = await crypto.subtle.sign("HMAC", key, enc.encode(body));
        const sig = [...new Uint8Array(mac)].map(b =>
            b.toString(16).padStart(2, "0")).join("");
        await fetch(e.MAIL_WAKE_URL ||
            "https://example.com/mail-wake", {
            method: "POST",
            headers: { "Content-Type": "application/json",
                "X-Mail-Wake-Signature": sig }, body });
    } catch (err) { console.error("mail-wake error", err); }
}


async function receiveEmail(
    message: ForwardableEmailMessage, env: Bindings, ctx: ExecutionContext,
    allowForward: boolean = true, onStored?: () => void
): Promise<void> {
    const toAddress = normalizeAddressDomain(message.to);
    if (await isBlocked(message, env)) {
        message.setReject("Reject from address");
        console.log(`Reject message from ${message.from} to ${toAddress}`);
        return;
    }
    const rawEmail = await new Response(message.raw).text();
    const parsedEmailContext: ParsedEmailContext = {
        rawEmail: rawEmail
    };

    // check if junk mail
    try {
        const is_junk = await check_if_junk_mail(env, toAddress, parsedEmailContext, message.headers.get("Message-ID"));
        if (is_junk) {
            message.setReject("Junk mail");
            console.log(`Junk mail from ${message.from} to ${toAddress}`);
            return;
        }
    } catch (error) {
        console.error("check junk mail error", error);
    }

    // check if unknown address mail
    try {
        const emailRuleSettings = await getJsonSetting<EmailRuleSettings>(
            { env: env } as Context<HonoCustomType>, CONSTANTS.EMAIL_RULE_SETTINGS_KEY
        );
        if (emailRuleSettings?.blockReceiveUnknowAddressEmail) {
            const db_address_id = await env.DB.prepare(
                `SELECT id FROM address where name = ? `
            ).bind(toAddress).first("id");
            if (!db_address_id) {
                message.setReject("Unknown address");
                console.log(`Unknown address mail from ${message.from} to ${toAddress}`);
                return;
            }
        }
    } catch (error) {
        console.error("check unknown address mail error", error);
    }

    // remove attachment if configured or size > 2MB
    try {
        await remove_attachment_if_need(env, parsedEmailContext, message.from, toAddress, message.rawSize);
    } catch (error) {
        console.error("remove attachment error", error);
    }

    const message_id = message.headers.get("Message-ID");
    // save email
    const storedMailId = await storeRawMail(
        env, message.from, toAddress, message_id, parsedEmailContext.rawEmail
    ).then(({ success, meta }) => {
        if (!success) {
            message.setReject(`Failed save message to ${toAddress}`);
            console.error(`Failed save message from ${message.from} to ${toAddress}`);
        }
        return success ? meta.last_row_id : undefined;
    }).catch((error) => {
        console.error("save email error", error);
        return undefined;
    });
    if (storedMailId) onStored?.();

    // forward email
    const { deleteOriginal: deleteAfterForward } = allowForward
        ? await forwardEmail(message, env, rawEmail,
            (targetMessage, onTargetStored) => receiveEmail(targetMessage, env, ctx, false, onTargetStored))
        : { deleteOriginal: false };

    // AI email content extraction
    const aiExtractResult = await extractEmailInfo(parsedEmailContext, env, storedMailId, toAddress);

    // send email to telegram
    try {
        await sendMailToTelegram(
            { env: env } as Context<HonoCustomType>,
            toAddress, parsedEmailContext, storedMailId, aiExtractResult);
    } catch (error) {
        console.error("send mail to telegram error", error);
    }

    // send webhook
    try {
        await triggerWebhook(
            { env: env } as Context<HonoCustomType>,
            toAddress, parsedEmailContext, storedMailId, aiExtractResult
        );
    } catch (error) {
        console.error("send webhook error", error);
    }

    // send bark notification
    try {
        const parsedForBark = await commonParseMail(parsedEmailContext);
        await sendBark(env, message.from, toAddress,
            parsedForBark?.subject ?? "",
            [parsedForBark?.text, parsedForBark?.html].filter(Boolean).join("\n"),
            aiExtractResult);
        await notifyCommentMail(env, message.from, toAddress,
            parsedForBark?.subject ?? "", message_id ?? "");
    } catch (error) {
        console.error("send bark error", error);
    }

    // trigger another worker
    try {
        const parsedEmail = (await commonParseMail(parsedEmailContext));
        const parsedText = parsedEmail?.text ?? ""
        const rpcEmail: RPCEmailMessage = {
            from: message.from,
            to: toAddress,
            rawEmail: rawEmail,
            headers: message.headers
        }
        await triggerAnotherWorker({ env: env } as Context<HonoCustomType>, rpcEmail, parsedText);
    } catch (error) {
        console.error("trigger another worker error", error);
    }

    // auto reply email
    if (allowForward) await auto_reply(message, env, toAddress);

    const shouldDeleteMail = deleteAfterForward;
    if (shouldDeleteMail && storedMailId) await deleteRawMail(env, storedMailId, toAddress);
}

async function email(message: ForwardableEmailMessage, env: Bindings, ctx: ExecutionContext): Promise<void> {
    await receiveEmail(message, env, ctx);
}

export { email }
