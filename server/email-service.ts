import { Resend } from 'resend';

// Created on first use: constructing Resend without a key throws, which used to crash the server at startup
let resendClient: Resend | null = null;
function getResend(): Resend {
  resendClient ??= new Resend(process.env.RESEND_API_KEY);
  return resendClient;
}

/** The part of the Resend client we use, so tests can pass a mock */
export type EmailClient = { emails: Pick<Resend["emails"], "send"> };

const FROM_EMAIL = 'GoodBags <noreply@goodbags.tech>';

interface CharityNotificationData {
  charityName: string;
  charityEmail: string;
  tokenName: string;
  tokenSymbol: string;
  tokenMintAddress: string;
  creatorWallet: string;
  approvalLink: string;
}

export async function sendCharityApprovalEmail(data: CharityNotificationData): Promise<{ success: boolean; messageId?: string; error?: string }> {
  if (!process.env.RESEND_API_KEY) {
    console.warn('[Email] RESEND_API_KEY not configured, skipping email notification');
    return { success: false, error: 'Email service not configured' };
  }

  try {
    const { data: result, error } = await getResend().emails.send({
      from: FROM_EMAIL,
      to: data.charityEmail,
      subject: `A charity coin was launched in support of ${data.charityName}`,
      html: generateApprovalEmailHtml(data),
      text: generateApprovalEmailText(data),
    });

    if (error) {
      console.error('[Email] Failed to send charity approval email:', error);
      return { success: false, error: error.message };
    }

    console.log(`[Email] Sent approval notification to ${data.charityEmail} for token ${data.tokenName}, messageId: ${result?.id}`);
    return { success: true, messageId: result?.id };
  } catch (err: any) {
    console.error('[Email] Error sending charity approval email:', err);
    return { success: false, error: err.message || 'Unknown error' };
  }
}

// Coin details are chosen by whoever launches the coin, so they are escaped in the HTML version
export function generateApprovalEmailHtml(data: CharityNotificationData): string {
  const charityName = escapeHtml(data.charityName);
  const tokenName = escapeHtml(data.tokenName);
  const tokenSymbol = escapeHtml(data.tokenSymbol);
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>A charity coin was launched in support of ${charityName}</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
    <h1 style="color: white; margin: 0; font-size: 24px;">A charity coin was launched for you</h1>
  </div>

  <div style="background: #f9fafb; padding: 30px; border: 1px solid #e5e7eb; border-top: none;">
    <p style="font-size: 16px; margin-bottom: 20px;">Hello <strong>${charityName}</strong>,</p>

    <p style="font-size: 16px; margin-bottom: 20px;">
      A charity coin was launched on GoodBags in support of your organization. Your share of the coin's
      trading fees builds up in the coin's Bags.fm fee config, and you claim it on Bags.fm with your X account.
    </p>

    <div style="background: white; border: 1px solid #e5e7eb; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <h2 style="margin: 0 0 15px 0; font-size: 18px; color: #10b981;">Coin details</h2>
      <table style="width: 100%; border-collapse: collapse;">
        <tr>
          <td style="padding: 8px 0; color: #6b7280;">Coin name:</td>
          <td style="padding: 8px 0; font-weight: 600;">${tokenName}</td>
        </tr>
        <tr>
          <td style="padding: 8px 0; color: #6b7280;">Symbol:</td>
          <td style="padding: 8px 0; font-weight: 600;">$${tokenSymbol}</td>
        </tr>
        <tr>
          <td style="padding: 8px 0; color: #6b7280;">Mint address:</td>
          <td style="padding: 8px 0; font-family: monospace; font-size: 12px; word-break: break-all;">${escapeHtml(data.tokenMintAddress)}</td>
        </tr>
        <tr>
          <td style="padding: 8px 0; color: #6b7280;">Creator wallet:</td>
          <td style="padding: 8px 0; font-family: monospace; font-size: 12px; word-break: break-all;">${escapeHtml(data.creatorWallet)}</td>
        </tr>
      </table>
    </div>

    <h3 style="font-size: 16px; margin: 25px 0 15px 0;">Approve or deny this coin</h3>

    <p style="font-size: 14px; color: #6b7280; margin-bottom: 20px;">
      Open the charity portal and sign in with your organization's official X account to endorse this coin,
      or deny it if you don't want to be associated with it. Only the X account on file for your charity can do this.
    </p>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${data.approvalLink}" style="display: inline-block; background: #10b981; color: white; padding: 14px 28px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">
        Open the charity portal
      </a>
    </div>

    <div style="background: #fef3c7; border: 1px solid #f59e0b; border-radius: 8px; padding: 15px; margin: 20px 0;">
      <p style="margin: 0; font-size: 14px; color: #92400e;">
        <strong>Important:</strong> If you don't recognize this coin or didn't expect it, you can deny it so it
        is clearly marked as not endorsed by your organization.
      </p>
    </div>

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

    <p style="font-size: 14px; color: #6b7280; margin-bottom: 10px;">
      <strong>About GoodBags:</strong> GoodBags is charity fundraising infrastructure on Solana. People launch coins
      on Bags.fm with a charity's share written into the coin's fee split, and the charity claims its share on-chain.
    </p>

    <p style="font-size: 12px; color: #9ca3af; margin-top: 20px;">
      If you have any questions, please contact us at contact@master22solutions.com
    </p>
  </div>

  <div style="background: #1f2937; padding: 20px; border-radius: 0 0 12px 12px; text-align: center;">
    <p style="color: #9ca3af; font-size: 12px; margin: 0;">
      © ${new Date().getFullYear()} GoodBags · <a href="https://goodbags.tech" style="color: #10b981;">goodbags.tech</a>
    </p>
  </div>
</body>
</html>
  `.trim();
}

export function generateApprovalEmailText(data: CharityNotificationData): string {
  return `
A charity coin was launched in support of ${data.charityName}

Hello ${data.charityName},

A charity coin was launched on GoodBags in support of your organization. Your share of the coin's trading fees builds up in the coin's Bags.fm fee config, and you claim it on Bags.fm with your X account.

COIN DETAILS:
- Coin name: ${data.tokenName}
- Symbol: $${data.tokenSymbol}
- Mint address: ${data.tokenMintAddress}
- Creator wallet: ${data.creatorWallet}

APPROVE OR DENY THIS COIN

Open the charity portal and sign in with your organization's official X account to endorse this coin, or deny it if you don't want to be associated with it. Only the X account on file for your charity can do this.

Charity portal: ${data.approvalLink}

IMPORTANT: If you don't recognize this coin or didn't expect it, you can deny it so it is clearly marked as not endorsed by your organization.

---

About GoodBags: GoodBags is charity fundraising infrastructure on Solana. People launch coins on Bags.fm with a charity's share written into the coin's fee split, and the charity claims its share on-chain.

If you have any questions, please contact us at contact@master22solutions.com

© ${new Date().getFullYear()} GoodBags · goodbags.tech
  `.trim();
}

export function generateApprovalLink(tokenMintAddress: string, charityId: string): string {
  const baseUrl = process.env.APP_URL || 'https://goodbags.tech';
  // Include reauth=true to force fresh X login when clicking from email
  return `${baseUrl}/charity-portal?token=${tokenMintAddress}&charity=${charityId}&reauth=true`;
}


interface CharityVerificationEmailData {
  charityName: string;
  charityEmail: string;
  verificationLink: string;
  // X payout only: where the charity confirms its X account (/charities/:id/confirm-x)
  confirmXLink?: string;
}

/**
 * Email the verification link to the address on a charity application. The link (which
 * contains the token) is never logged. Never throws.
 */
export async function sendCharityVerificationEmail(
  data: CharityVerificationEmailData,
  client?: EmailClient
): Promise<{ success: boolean; error?: string }> {
  if (!client && !process.env.RESEND_API_KEY) {
    console.warn('[Email] RESEND_API_KEY not configured, verification email not sent');
    return { success: false, error: 'Email service not configured' };
  }

  try {
    const { error } = await (client ?? getResend()).emails.send({
      from: FROM_EMAIL,
      to: data.charityEmail,
      subject: `Verify ${data.charityName}'s email for GoodBags`,
      html: `<p>Hello ${escapeHtml(data.charityName)},</p>
<p>Someone applied to register ${escapeHtml(data.charityName)} on GoodBags with this email address. To confirm it belongs to your organization, open this link within 24 hours:</p>
<p><a href="${data.verificationLink}">Verify this email address</a></p>
${data.confirmXLink ? `<p>Your organization will be paid through its X account. Confirm your X account by signing in with it here: <a href="${data.confirmXLink}">Confirm your X account</a></p>\n` : ""}<p>If you didn't apply, you can ignore this email.</p>
<p>GoodBags, <a href="https://goodbags.tech">goodbags.tech</a></p>`,
      text: `Hello ${data.charityName},

Someone applied to register ${data.charityName} on GoodBags with this email address. To confirm it belongs to your organization, open this link within 24 hours:

${data.verificationLink}
${data.confirmXLink ? `\nYour organization will be paid through its X account. Confirm your X account by signing in with it here:\n\n${data.confirmXLink}\n` : ""}
If you didn't apply, you can ignore this email.

GoodBags, goodbags.tech`,
    });
    if (error) {
      console.error('[Email] Failed to send verification email:', error.message);
      return { success: false, error: error.message };
    }
    console.log(`[Email] Sent verification email for ${data.charityName}`);
    return { success: true };
  } catch (err: any) {
    console.error('[Email] Error sending verification email:', err?.message || err);
    return { success: false, error: err?.message || 'Unknown error' };
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

interface LaunchPermissionEmailData {
  charityName: string;
  charityEmail: string;
  creatorWallet: string;
  creatorXHandle: string | null;
  coin: { name: string; symbol: string; description: string | null; imageUrl: string | null; initialBuyAmount: string };
  splitLines: { label: string; percent: string }[];
  splitIntro: string;
  deployerNote: string;
  reviewLink: string;
  expiresAt: Date;
}

/**
 * Asks a charity for permission BEFORE a coin is launched for it (server/launch-requests.ts).
 * Coin details are chosen by the creator, so they are escaped in the HTML version.
 */
export async function sendLaunchPermissionRequestEmail(
  data: LaunchPermissionEmailData,
  client?: EmailClient
): Promise<{ success: boolean; error?: string }> {
  if (!client && !process.env.RESEND_API_KEY) {
    console.warn('[Email] RESEND_API_KEY not configured, launch permission email not sent');
    return { success: false, error: 'Email service not configured' };
  }
  const who = data.creatorXHandle ? `@${data.creatorXHandle} (wallet ${data.creatorWallet})` : `the creator with wallet ${data.creatorWallet}`;
  const expires = data.expiresAt.toUTCString();
  const e = escapeHtml;
  const splitHtml = data.splitLines
    .map((l) => `<tr><td style="padding: 4px 0; color: #6b7280;">${e(l.label)}</td><td style="padding: 4px 0; text-align: right;"><strong>${e(l.percent)}</strong></td></tr>`)
    .join("");
  try {
    const { error } = await (client ?? getResend()).emails.send({
      from: FROM_EMAIL,
      to: data.charityEmail,
      subject: `Permission request: a charity coin for ${data.charityName}`,
      html: `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Permission request for ${e(data.charityName)}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
    <h1 style="color: white; margin: 0; font-size: 24px;">May we launch a coin for you?</h1>
  </div>
  <div style="background: #f9fafb; padding: 30px; border: 1px solid #e5e7eb; border-top: none;">
    <p style="font-size: 16px;">Hello <strong>${e(data.charityName)}</strong>,</p>
    <p style="font-size: 16px;">${e(who)} would like to launch a charity coin on GoodBags in support of your organization. Nothing has been launched: the coin is only created if you approve it.</p>
    <div style="background: white; border: 1px solid #e5e7eb; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <h2 style="margin: 0 0 15px 0; font-size: 18px; color: #10b981;">Coin details</h2>
      <p style="margin: 4px 0;"><strong>Name:</strong> ${e(data.coin.name)}</p>
      <p style="margin: 4px 0;"><strong>Symbol:</strong> ${e(data.coin.symbol)}</p>
      ${data.coin.description ? `<p style="margin: 4px 0;"><strong>Description:</strong> ${e(data.coin.description)}</p>` : ""}
      ${data.coin.imageUrl ? `<p style="margin: 4px 0;"><strong>Image:</strong> ${e(data.coin.imageUrl)}</p>` : ""}
      <p style="margin: 4px 0;"><strong>Creator's initial buy:</strong> ${e(data.coin.initialBuyAmount)} SOL</p>
    </div>
    <div style="background: white; border: 1px solid #e5e7eb; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <h2 style="margin: 0 0 10px 0; font-size: 18px; color: #10b981;">Your share of trading fees</h2>
      <p style="margin: 0 0 8px 0; color: #6b7280; font-size: 14px;">This is the split the creator sees on the launch form. ${e(data.splitIntro)}</p>
      <table style="width: 100%; font-size: 14px;">${splitHtml}</table>
      <p style="margin: 10px 0 0 0; color: #6b7280; font-size: 13px;">${e(data.deployerNote)}</p>
    </div>
    <p style="font-size: 16px;">To approve, you confirm how you receive your share: a Solana wallet, or your X account (you sign in with it). Approving also lists your organization on GoodBags.</p>
    <p style="text-align: center; margin: 30px 0;"><a href="${data.reviewLink}" style="background: #10b981; color: white; padding: 12px 28px; border-radius: 8px; text-decoration: none; font-weight: 600;">Review and approve or decline</a></p>
    <p style="font-size: 14px; color: #6b7280;">This link expires on ${e(expires)}. If you don't recognise this request, you can ignore this email or decline it.</p>
  </div>
  <div style="text-align: center; padding: 20px; color: #9ca3af; font-size: 12px;"><p>GoodBags, <a href="https://goodbags.tech" style="color: #10b981;">goodbags.tech</a></p></div>
</body>
</html>`,
      text: `Hello ${data.charityName},

${who} would like to launch a charity coin on GoodBags in support of your organization. Nothing has been launched: the coin is only created if you approve it.

Coin details
Name: ${data.coin.name}
Symbol: ${data.coin.symbol}
${data.coin.description ? `Description: ${data.coin.description}\n` : ""}${data.coin.imageUrl ? `Image: ${data.coin.imageUrl}\n` : ""}Creator's initial buy: ${data.coin.initialBuyAmount} SOL

Your share of trading fees
This is the split the creator sees on the launch form. ${data.splitIntro}
${data.splitLines.map((l) => `${l.label}: ${l.percent}`).join("\n")}
${data.deployerNote}

To approve, you confirm how you receive your share: a Solana wallet, or your X account (you sign in with it). Approving also lists your organization on GoodBags.

Review and approve or decline:
${data.reviewLink}

This link expires on ${expires}. If you don't recognise this request, you can ignore this email or decline it.

GoodBags, goodbags.tech`,
    });
    if (error) {
      console.error('[Email] Failed to send launch permission email:', error.message);
      return { success: false, error: error.message };
    }
    console.log(`[Email] Sent launch permission request for ${data.charityName}`);
    return { success: true };
  } catch (err: any) {
    console.error('[Email] Error sending launch permission email:', err?.message || err);
    return { success: false, error: err?.message || 'Unknown error' };
  }
}

interface LaunchDecisionEmailData {
  creatorEmail: string;
  charityName: string;
  coinName: string;
  coinSymbol: string;
  approved: boolean;
  note: string | null;
  launchLink: string;
}

/** Tells the creator (if they gave an email) that the charity approved or declined their request. */
export async function sendLaunchRequestDecisionEmail(
  data: LaunchDecisionEmailData,
  client?: EmailClient
): Promise<{ success: boolean; error?: string }> {
  if (!client && !process.env.RESEND_API_KEY) {
    console.warn('[Email] RESEND_API_KEY not configured, launch decision email not sent');
    return { success: false, error: 'Email service not configured' };
  }
  const e = escapeHtml;
  const headline = data.approved
    ? `${data.charityName} approved your coin ${data.coinName} (${data.coinSymbol})`
    : `${data.charityName} declined your coin ${data.coinName} (${data.coinSymbol})`;
  const body = data.approved
    ? "It's ready to launch. Open the link below with the same wallet you used for the request, and launch with one click."
    : "The coin can't be launched for this charity.";
  try {
    const { error } = await (client ?? getResend()).emails.send({
      from: FROM_EMAIL,
      to: data.creatorEmail,
      subject: headline,
      html: `<p>${e(headline)}.</p>
<p>${e(body)}</p>
${data.note ? `<p>Note from the charity: ${e(data.note)}</p>` : ""}
${data.approved ? `<p><a href="${data.launchLink}">Approved, ready to launch</a></p>` : ""}
<p>GoodBags, <a href="https://goodbags.tech">goodbags.tech</a></p>`,
      text: `${headline}.

${body}
${data.note ? `\nNote from the charity: ${data.note}\n` : ""}${data.approved ? `\n${data.launchLink}\n` : ""}
GoodBags, goodbags.tech`,
    });
    if (error) {
      console.error('[Email] Failed to send launch decision email:', error.message);
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: any) {
    console.error('[Email] Error sending launch decision email:', err?.message || err);
    return { success: false, error: err?.message || 'Unknown error' };
  }
}
