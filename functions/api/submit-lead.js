import { createQualifyToken, hashIdentifiers, canonicalizePhone } from "./_meta.js";
import { postToCampaign, queueLead, flushQueue, isEnqueueWindowOpen } from "./_agents-queue.js";

function normalizePhoneE164(phone) {
  const digits = canonicalizePhone(phone);
  return digits ? "+" + digits : "";
}

export async function onRequestOptions(context) {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    },
  });
}

export async function onRequestPost(context) {
  try {
    const data = await context.request.json();
    const leadPhone = normalizePhoneE164(data.phone);

    // Send the lead into the Muktam Agents campaign queue.
    try {
      const AGENTS_API_KEY = context.env.AGENTS_API_KEY;
      const LEADS_QUEUE = context.env.LEADS_QUEUE;
      if (!AGENTS_API_KEY) {
        console.warn('[submit-lead] AGENTS_API_KEY not configured; skipping campaign enqueue');
      } else if (!leadPhone) {
        console.warn('[submit-lead] No phone number on lead; skipping campaign enqueue');
      } else {
        const enquirySummary = [
          data.source ? `source: ${data.source}` : 'source: website_lead_form',
          data.company ? `company: ${data.company}` : null,
          data.website ? `website: ${data.website}` : null,
          data.category ? `category: ${data.category}` : null,
          data.volume ? `daily_volume: ${data.volume}` : null,
          data.email ? `email: ${data.email}` : null,
          data.utm_source ? `utm_source: ${data.utm_source}` : null,
          data.utm_medium ? `utm_medium: ${data.utm_medium}` : null,
          data.utm_campaign ? `utm_campaign: ${data.utm_campaign}` : null,
          data.page_url ? `page_url: ${data.page_url}` : null,
        ].filter(Boolean).join(' | ');

        const mappedContext = {
          lead_name: data.name || '',
          enquiry_source: enquirySummary,
          call_stage: 'new_lead',
          previous_call_summary: 'No previous call.',
        };

        const fullContext = {
          customer_name: data.name || '',
          customer_email: data.email || '',
          customer_phone: leadPhone,
          company_name: data.company || '',
          company_website: data.website || '',
          company_category: data.category || '',
          estimated_call_volume: data.volume || '',
          source: data.source || 'website_lead_form',
          name: data.name || '',
          email: data.email || '',
          phone: leadPhone,
          company: data.company || '',
          website: data.website || '',
          category: data.category || '',
          volume: data.volume || '',
          page_url: data.page_url || '',
          page_path: data.page_path || '',
          page_title: data.page_title || '',
          referrer: data.referrer || '',
          submitted_at: data.submitted_at || '',
          event_id: data.event_id || '',
          external_id: data.external_id || '',
          utm_source: data.utm_source || '',
          utm_medium: data.utm_medium || '',
          utm_campaign: data.utm_campaign || '',
          utm_term: data.utm_term || '',
          utm_content: data.utm_content || '',
          utm_id: data.utm_id || '',
          gclid: data.gclid || '',
          fbclid: data.fbclid || '',
          li_fat_id: data.li_fat_id || '',
          msclkid: data.msclkid || '',
          ...mappedContext,
        };
        Object.entries(data).forEach(([key, value]) => {
          if (value === null || value === undefined || typeof value === 'object') return;
          if (!(key in fullContext)) fullContext[key] = value;
        });

        const sourceUuid = data.event_id || data.external_id || ('lead_' + Date.now());
        const basePayload = {
          phone_number: leadPhone,
          source_uuid: sourceUuid,
          language: data.language || 'hi',
        };
        const fullPayload = { ...basePayload, initial_context: fullContext };
        const mappedPayload = { ...basePayload, initial_context: mappedContext };

        const windowOpen = isEnqueueWindowOpen();
        let enqueued = false;

        if (windowOpen || !LEADS_QUEUE) {
          let result = await postToCampaign(fullPayload, AGENTS_API_KEY);
          if (!result.ok && (result.status === 400 || result.status === 422)) {
            console.warn('[submit-lead] Full-context enqueue failed, retrying with mapped variables only:', result.status, result.error);
            result = await postToCampaign(mappedPayload, AGENTS_API_KEY);
          }
          if (result.ok) {
            enqueued = true;
          } else {
            console.error('[submit-lead] Campaign enqueue failed:', result.status, result.error);
          }
        }

        if (!enqueued) {
          if (LEADS_QUEUE) {
            await queueLead(LEADS_QUEUE, mappedPayload);
            console.warn('[submit-lead] Lead queued for retry at 9am IST');
          } else {
            console.error('[submit-lead] LEADS_QUEUE KV binding not configured; lead could not be queued');
          }
        } else if (LEADS_QUEUE) {
          const flushPromise = flushQueue(LEADS_QUEUE, AGENTS_API_KEY)
            .catch((e) => console.error('[submit-lead] Queue flush error:', e));
          if (typeof context.waitUntil === 'function') {
            context.waitUntil(flushPromise);
          } else {
            await flushPromise;
          }
        }
      }
    } catch (enqueueError) {
      console.error('[submit-lead] Campaign enqueue error:', enqueueError);
    }

    // Attempt to pull key from Cloudflare Env
    const BREVO_API_KEY = context.env.BREVO_API_KEY;
    if (!BREVO_API_KEY) {
        return new Response(JSON.stringify({ error: 'Brevo API key not configured in environment' }), { status: 500 });
    }

    // Build a signed one-click "Mark as Qualified" link for the notification email.
    let qualifyButton = '';
    try {
      const fb = data.facebook || {};
      const user = fb.user || {};
      const hashed = await hashIdentifiers({
        email: user.email,
        phone: user.phone,
        first_name: user.first_name,
        last_name: user.last_name,
        external_id: fb.external_id,
      });
      const ip = context.request.headers.get('CF-Connecting-IP') || '';
      const token = await createQualifyToken(context.env, {
        eid: fb.event_id || '',
        t: fb.conversion_happened_at || Date.now(),
        url: fb.page_url || data.page_url || '',
        em: hashed.em,
        ph: hashed.ph,
        fn: hashed.fn,
        ln: hashed.ln,
        external_id: hashed.external_id,
        fbp: fb.fbp || '',
        fbc: fb.fbc || '',
        ip,
        ua: fb.client_user_agent || '',
      });
      const origin = new URL(context.request.url).origin;
      const qualifyUrl = origin + '/api/qualify-lead?token=' + encodeURIComponent(token);
      qualifyButton = `
            <div style="margin: 24px 0; text-align: center;">
                <a href="${qualifyUrl}" style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:10px;font-weight:600;font-size:15px;">&#9989; Mark as High-Quality Lead</a>
                <p style="color:#94a3b8;font-size:12px;margin:8px 0 0;">Clicking this sends a Qualified_Lead signal to Meta.</p>
            </div>`;
    } catch (e) {
      console.error('qualify token error:', e);
    }

    const payload = {
      sender: {
        name: "Muktam AI Leads",
        email: "mihirvt@gmail.com"
      },
      to: [
        {
          email: "mihirvt@gmail.com",
          name: "Mihir"
        }
      ],
      subject: `New Lead: ${data.name || 'Unknown'}`,
      htmlContent: `
        <div style="font-family: sans-serif; padding: 20px;">
            <h2 style="color: #333;">New Lead Received from Website</h2>
            <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd; width: 150px;"><strong>Name:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.name || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>Email:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.email || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>Phone:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${leadPhone || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>Company:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.company || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>Website:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.website || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>Category:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.category || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>Volume:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.volume || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>Source:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.source || 'N/A'}</td></tr>
            </table>

            ${qualifyButton}

            <h3 style="color: #555;">Attribution Info</h3>
            <table style="width: 100%; border-collapse: collapse;">
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd; width: 150px;"><strong>UTM Source:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.utm_source || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>UTM Medium:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.utm_medium || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>UTM Campaign:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.utm_campaign || 'N/A'}</td></tr>
                <tr><td style="padding: 8px; border-bottom: 1px solid #ddd;"><strong>Page URL:</strong></td><td style="padding: 8px; border-bottom: 1px solid #ddd;">${data.page_url || 'N/A'}</td></tr>
            </table>
        </div>
      `
    };

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'api-key': BREVO_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const err = await response.text();
      console.error('Brevo API Error:', err);
      return new Response(JSON.stringify({ error: 'Failed to send email' }), {
        status: response.status,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Content-Type': 'application/json'
        }
      });
    }

    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'application/json'
      }
    });

  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'application/json'
      }
    });
  }
}
