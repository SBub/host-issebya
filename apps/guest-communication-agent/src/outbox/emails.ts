export interface HostQuestionContext {
  recipients: string[];
  tenantName: string;
  question: string;
  unitName: string | null;
  questionStatus: string;
}

export interface GuestAnswerContext {
  recipient: string | null;
  hostName: string;
  conversationId: string;
  unitId: string | null;
  unitName: string | null;
  readAt: string | null;
}

export interface HostQuotaContext {
  recipients: string[];
  tenantName: string;
  used: number;
  included: number;
  // The month's overage, frozen on its quota row.
  overagePercent: number;
}

export interface Email {
  to: string[];
  subject: string;
  text: string;
  html: string;
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

function baseUrl(webAppUrl: string): string {
  return webAppUrl.replace(/\/+$/, "");
}

function htmlPage(paragraphs: string[], link: string, linkLabel: string): string {
  const body = paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("\n");
  return `${body}\n<p><a href="${escapeHtml(link)}">${escapeHtml(linkLabel)}</a></p>`;
}

// Never the guest's message text: only the agent's summary of the question.
export function hostNewQuestionEmail(ctx: HostQuestionContext, webAppUrl: string): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/inbox`;
  const where = ctx.unitName ? ` about ${ctx.unitName}` : "";
  const intro = `A guest asked a question${where} that the assistant could not answer.`;
  const question = `Question: ${ctx.question}`;
  return {
    to: ctx.recipients,
    subject: `New guest question for ${ctx.tenantName}`,
    text: `${intro}\n\n${question}\n\nAnswer it in your inbox: ${link}\n`,
    html: htmlPage([intro, question], link, "Open your inbox"),
  };
}

// Never the answer text: the guest reads it in the chat.
export function guestHostAnswerEmail(
  ctx: GuestAnswerContext & { recipient: string },
  webAppUrl: string,
): Email {
  const path = ctx.unitId ? `/stay/${ctx.unitId}` : `/chats/${ctx.conversationId}`;
  const link = `${baseUrl(webAppUrl)}${path}`;
  const where = ctx.unitName ? ` about ${ctx.unitName}` : "";
  const intro = `${ctx.hostName} answered your question${where}.`;
  return {
    to: [ctx.recipient],
    subject: `${ctx.hostName} answered your question`,
    text: `${intro}\n\nRead the answer in the chat: ${link}\n`,
    html: htmlPage([intro], link, "Open the chat"),
  };
}

// No guest data: counts only.
export function hostQuotaWarningEmail(ctx: HostQuotaContext, webAppUrl: string): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard`;
  const usage = `${ctx.tenantName} has used ${ctx.used} of ${ctx.included} AI replies included this month.`;
  const atLimit = "At the limit the assistant asks guests to wait for your personal reply.";
  const overage =
    ctx.overagePercent > 0
      ? `A ${ctx.overagePercent} percent overage keeps conversations going after that. ${atLimit}`
      : atLimit;
  return {
    to: ctx.recipients,
    subject: `${ctx.tenantName} has used 80 percent of its AI replies this month`,
    text: `${usage}\n\n${overage}\n\nSee your usage: ${link}\n`,
    html: htmlPage([usage, overage], link, "Open your dashboard"),
  };
}
