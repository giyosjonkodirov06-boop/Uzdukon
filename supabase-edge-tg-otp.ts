// Supabase Edge Function: tg-otp
// Joylashtirish: Supabase Dashboard -> Edge Functions -> Deploy a new function -> nomi: tg-otp
// Secrets bo'limiga qo'shing:
//   TELEGRAM_BOT_TOKEN = <sizning bot tokeningiz>
//   SUPER_ADMIN_CHAT_ID = 249424401

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const token = Deno.env.get("TELEGRAM_BOT_TOKEN") || "";
    const superChat = Deno.env.get("SUPER_ADMIN_CHAT_ID") || "";
    if (!token) {
      return new Response(JSON.stringify({ ok: false, error: "TELEGRAM_BOT_TOKEN sozlanmagan" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const action = body.action || "";

    if (action === "send_super") {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: superChat, text: String(body.text || "") }),
      });
      return new Response(JSON.stringify({ ok: r.ok }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "send_otp") {
      const regToken = String(body.token || "").trim().toLowerCase();
      const otp = String(body.otp || "").trim();
      const login = String(body.login || "").trim();
      if (!regToken || !otp) {
        return new Response(JSON.stringify({ ok: false, error: "token/otp yo'q" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const updRes = await fetch(`https://api.telegram.org/bot${token}/getUpdates?limit=100`);
      const upd = await updRes.json();
      const needle = `/start ${regToken}`;
      let chatId = null;
      if (upd.ok && Array.isArray(upd.result)) {
        for (let i = upd.result.length - 1; i >= 0; i--) {
          const msg = upd.result[i]?.message;
          const txt = String(msg?.text || "").trim().toLowerCase();
          if (txt === needle || txt.startsWith(needle + " ")) {
            chatId = msg.chat.id;
            break;
          }
        }
      }
      if (!chatId) {
        return new Response(JSON.stringify({ ok: false, found: false }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const text = `🔐 UzDokon SaaS tasdiqlash kodi: ${otp}\n\nLogin: ${login}\n\nBu kodni saytdagi tasdiqlash oynasiga kiriting.`;
      const sendRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
      });
      return new Response(JSON.stringify({ ok: sendRes.ok, found: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ ok: false, error: "Noma'lum action" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
