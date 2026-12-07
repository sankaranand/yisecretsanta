// Supabase Edge Function: notify
// Sends short notification emails through Amazon SES (SMTP, port 465).
// Emails never contain who sent an anonymous message.
//
// Secrets to set (Supabase → Edge Functions → Secrets):
//   SMTP_HOST   e.g. email-smtp.ap-south-1.amazonaws.com
//   SMTP_USER   SES SMTP username
//   SMTP_PASS   SES SMTP password
//   MAIL_FROM   e.g. Yi Chris Mother Chris Child <yi@mail.pulsebay.in>
//   APP_URL     e.g. https://yi-santa.pages.dev
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided automatically.

import { createClient } from "npm:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.16";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const env = (k: string) => Deno.env.get(k) ?? "";
const APP_URL = env("APP_URL") || "https://example.pages.dev";

const transport = nodemailer.createTransport({
  host: env("SMTP_HOST"),
  port: 465,
  secure: true,
  auth: { user: env("SMTP_USER"), pass: env("SMTP_PASS") },
});

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function layout(heading: string, text: string, button = "Open the app") {
  return `<!doctype html><html><body style="margin:0;background:#f3f5f2;font-family:Arial,Helvetica,sans-serif;color:#17312a">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
  <table width="100%" style="max-width:480px;background:#ffffff;border-radius:14px" cellpadding="0" cellspacing="0">
  <tr><td style="height:6px;background:#f2711c;border-radius:14px 14px 0 0"></td></tr>
  <tr><td style="padding:28px 28px 8px"><div style="font-size:13px;color:#2e8b47;font-weight:bold">Yi Puducherry</div>
  <h1 style="font-size:22px;margin:8px 0 12px">${esc(heading)}</h1>
  <p style="font-size:15px;line-height:1.55;margin:0 0 22px">${text}</p>
  <a href="${APP_URL}" style="display:inline-block;background:#f2711c;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:10px">${esc(button)}</a>
  </td></tr><tr><td style="padding:22px 28px 26px;font-size:12px;color:#6b7c75">You are receiving this because you registered for Chris Mother Chris Child.</td></tr>
  </table></td></tr></table></body></html>`;
}

async function send(to: string[], subject: string, heading: string, text: string, button?: string) {
  if (!to.length) return 0;
  const html = layout(heading, text, button);
  const plain = `${heading}\n\n${text.replace(/<[^>]+>/g, "")}\n\n${APP_URL}`;
  // one email per person so addresses are never exposed to each other
  let sent = 0;
  for (const addr of to) {
    try {
      await transport.sendMail({ from: env("MAIL_FROM"), to: addr, subject, html, text: plain });
      sent++;
    } catch (e) {
      console.error("send failed", addr, e?.message);
    }
  }
  return sent;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const userClient = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: "Not logged in" }, 401);

    const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
    const { data: me } = await db.from("profiles").select("*").eq("id", user.id).single();
    if (!me) return json({ error: "No profile" }, 403);

    const body = await req.json().catch(() => ({}));
    const type = body?.type;

    const adminEmails = async () =>
      ((await db.from("profiles").select("email").eq("is_admin", true).eq("status", "approved")).data ?? [])
        .map((r: { email: string }) => r.email);

    // A new member finished registering → tell the super admins (once).
    if (type === "signup") {
      if (me.status !== "pending" || me.admin_notified || !me.full_name) return json({ skipped: true });
      await db.from("profiles").update({ admin_notified: true }).eq("id", me.id);
      const n = await send(await adminEmails(), "New registration waiting for approval",
        "Someone wants to join",
        `<b>${esc(me.full_name)}</b> (${esc(me.email)}) registered for Chris Mother Chris Child and is waiting for your approval.`,
        "Review registrations");
      return json({ sent: n });
    }

    // Admin approved someone → tell that person.
    if (type === "approved") {
      if (!me.is_admin) return json({ error: "Admins only" }, 403);
      const { data: u } = await db.from("profiles").select("email,full_name,status").eq("id", body.user_id).single();
      if (!u || u.status !== "approved") return json({ skipped: true });
      const n = await send([u.email], "You're in — join Chris Mother Chris Child",
        `Welcome, ${u.full_name}`,
        "Your registration is approved. Open the app to join the game and add your wishlist.", "Join the game");
      return json({ sent: n });
    }

    // Draw finished → tell every participant.
    if (type === "draw") {
      if (!me.is_admin) return json({ error: "Admins only" }, 403);
      const { data: g } = await db.from("games").select("id,status").eq("is_current", true).single();
      if (!g || g.status !== "drawn") return json({ skipped: true });
      const { data: rows } = await db.from("participants").select("profiles(email)").eq("game_id", g.id);
      // deno-lint-ignore no-explicit-any
      const emails = (rows ?? []).map((r: any) => r.profiles?.email).filter(Boolean);
      const n = await send(emails, "Your Chris Child is ready",
        "The draw is done",
        "Open the app to see who your Chris Child is and what is on their wishlist. Keep it secret until the Christmas event!",
        "See my Chris Child");
      return json({ sent: n });
    }

    // New anonymous message → tell the recipient, without saying who sent it.
    if (type === "message") {
      const { data: m } = await db.from("messages").select("*").eq("id", body.message_id).single();
      if (!m) return json({ skipped: true });
      const sender = m.from_giver ? m.pair_giver : m.pair_receiver;
      if (sender !== me.id) return json({ error: "Not your message" }, 403);
      const recipient = m.from_giver ? m.pair_receiver : m.pair_giver;
      // at most one email per thread every 15 minutes
      const since = new Date(new Date(m.created_at).getTime() - 15 * 60 * 1000).toISOString();
      const { count } = await db.from("messages").select("id", { count: "exact", head: true })
        .eq("pair_giver", m.pair_giver).eq("pair_receiver", m.pair_receiver).eq("from_giver", m.from_giver)
        .gte("created_at", since).lt("created_at", m.created_at);
      if ((count ?? 0) > 0) return json({ skipped: "throttled" });
      const { data: r } = await db.from("profiles").select("email").eq("id", recipient).single();
      const who = m.from_giver ? "your Chris Mother" : "your Chris Child";
      const n = await send(r ? [r.email] : [], `New message from ${who}`,
        `You have a message from ${who}`,
        "Open the app to read it and reply. Your secret stays safe.", "Read message");
      return json({ sent: n });
    }

    return json({ error: "Unknown type" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "Server error" }, 500);
  }
});
