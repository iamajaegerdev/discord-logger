/**
 * Discord Webhook Sender
 * A simple, self-contained module for sending messages and embeds to Discord webhooks.
 * Handles message chunking, embed limits, and rate limiting gracefully.
 */

// ============================================================================
// Configuration
// ============================================================================

/** Environment variable name for default webhook URL */
const DEFAULT_WEBHOOK_ENV = "DISCORD_WEBHOOK_URL";

// ============================================================================
// Types
// ============================================================================

export interface EmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface EmbedAuthor {
  name: string;
  url?: string;
  icon_url?: string;
}

export interface EmbedFooter {
  text: string;
  icon_url?: string;
}

export interface Embed {
  title?: string;
  description?: string;
  url?: string;
  timestamp?: string;
  color?: number;
  footer?: EmbedFooter;
  image?: { url: string };
  thumbnail?: { url: string };
  author?: EmbedAuthor;
  fields?: EmbedField[];
}

export interface WebhookOptions {
  username?: string;
  avatar_url?: string;
  content?: string;
}

export interface SendResult {
  success: boolean;
  messagesSent?: number;
  error?: string;
}

// ============================================================================
// Discord API Limits
// ============================================================================

const LIMITS = {
  contentLength: 2000,
  title: 256,
  description: 4096,
  fields: 25,
  fieldName: 256,
  fieldValue: 1024,
  footerText: 2048,
  authorName: 256,
  totalEmbedCharacters: 6000,
  embedsPerMessage: 10,
};

// ============================================================================
// Utility Functions
// ============================================================================

function truncate(text: string | undefined, limit: number): string | undefined {
  if (!text) return undefined;
  return text.length <= limit ? text : text.substring(0, limit - 3) + "...";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================================
// Message Chunking
// ============================================================================

function splitMessage(message: string): string[] {
  if (!message) return [];
  if (message.length <= LIMITS.contentLength) return [message];

  const chunks: string[] = [];
  let position = 0;

  while (position < message.length) {
    let end = Math.min(position + LIMITS.contentLength, message.length);

    // Find a good break point (newline or space)
    if (end < message.length) {
      const lastNewline = message.lastIndexOf("\n", end);
      if (lastNewline > position + LIMITS.contentLength / 2) {
        end = lastNewline + 1;
      } else {
        const lastSpace = message.lastIndexOf(" ", end);
        if (lastSpace > position + LIMITS.contentLength / 2) {
          end = lastSpace + 1;
        }
      }
    }

    chunks.push(message.slice(position, end));
    position = end;
  }

  return chunks;
}

// ============================================================================
// Embed Processing
// ============================================================================

function calculateEmbedSize(embed: Embed): number {
  let size = 0;
  if (embed.title) size += embed.title.length;
  if (embed.description) size += embed.description.length;
  if (embed.footer?.text) size += embed.footer.text.length;
  if (embed.author?.name) size += embed.author.name.length;
  if (embed.fields) {
    for (const field of embed.fields) {
      size += field.name.length + field.value.length;
    }
  }
  return size;
}

function sanitizeEmbed(embed: Embed): Embed {
  const sanitized: Embed = {};

  if (embed.title) sanitized.title = truncate(embed.title, LIMITS.title);
  if (embed.description) {
    sanitized.description = truncate(embed.description, LIMITS.description);
  }
  if (embed.url) sanitized.url = embed.url;
  if (embed.timestamp) sanitized.timestamp = embed.timestamp;
  if (embed.color !== undefined) sanitized.color = embed.color;

  if (embed.author) {
    sanitized.author = {
      name: truncate(embed.author.name, LIMITS.authorName) || "",
      url: embed.author.url,
      icon_url: embed.author.icon_url,
    };
  }

  if (embed.footer) {
    sanitized.footer = {
      text: truncate(embed.footer.text, LIMITS.footerText) || "",
      icon_url: embed.footer.icon_url,
    };
  }

  if (embed.image) sanitized.image = { url: embed.image.url };
  if (embed.thumbnail) sanitized.thumbnail = { url: embed.thumbnail.url };

  if (embed.fields?.length) {
    sanitized.fields = embed.fields.slice(0, LIMITS.fields).map((field) => ({
      name: truncate(field.name, LIMITS.fieldName) || "\u200B",
      value: truncate(field.value, LIMITS.fieldValue) || "\u200B",
      inline: field.inline,
    }));
  }

  return sanitized;
}

function chunkEmbeds(embeds: Embed[]): Embed[][] {
  if (embeds.length === 0) return [];

  const chunks: Embed[][] = [];
  let currentChunk: Embed[] = [];
  let currentSize = 0;

  for (const embed of embeds) {
    const sanitized = sanitizeEmbed(embed);
    const size = calculateEmbedSize(sanitized);

    const wouldExceedLimit = currentChunk.length >= LIMITS.embedsPerMessage ||
      (currentSize + size > LIMITS.totalEmbedCharacters &&
        currentChunk.length > 0);

    if (wouldExceedLimit) {
      chunks.push(currentChunk);
      currentChunk = [sanitized];
      currentSize = size;
    } else {
      currentChunk.push(sanitized);
      currentSize += size;
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}

// ============================================================================
// Discord API
// ============================================================================

interface ApiResult {
  success: boolean;
  status?: number;
  error?: string;
  retryAfter?: number;
}

async function sendToDiscord(
  webhookUrl: string,
  payload: {
    content?: string;
    embeds?: Embed[];
    username?: string;
    avatar_url?: string;
  },
): Promise<ApiResult> {
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (response.ok) {
      return { success: true };
    }

    // Handle rate limiting
    if (response.status === 429) {
      const retryAfter = parseFloat(response.headers.get("Retry-After") || "1");
      return { success: false, status: 429, retryAfter, error: "Rate limited" };
    }

    const errorText = await response.text();
    return {
      success: false,
      status: response.status,
      error: errorText || `Discord API error (${response.status})`,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ============================================================================
// Main Send Function
// ============================================================================

/**
 * Send a message or embed(s) to a Discord webhook.
 *
 * @param content - Text message string, single Embed, or array of Embeds
 * @param webhookUrl - Discord webhook URL (falls back to DISCORD_WEBHOOK_URL env var)
 * @param options - Optional username, avatar, or content to accompany embeds
 *
 * @example
 * // Send a simple message
 * await send("Hello, Discord!");
 *
 * @example
 * // Send an embed
 * await send({ title: "Alert", description: "Something happened", color: 0xff0000 });
 *
 * @example
 * // Send with custom username
 * await send("Hello!", webhookUrl, { username: "My Bot" });
 */
export async function send(
  content: string | Embed | Embed[],
  webhookUrl?: string,
  options: WebhookOptions = {},
): Promise<SendResult> {
  const url = webhookUrl || Deno.env.get(DEFAULT_WEBHOOK_ENV);
  if (!url) {
    return { success: false, error: "No webhook URL provided" };
  }

  const isEmbed = typeof content !== "string";

  if (isEmbed) {
    return sendEmbeds(
      Array.isArray(content) ? content : [content],
      url,
      options,
    );
  } else {
    return sendText(content, url, options);
  }
}

async function sendText(
  message: string,
  webhookUrl: string,
  options: WebhookOptions,
): Promise<SendResult> {
  const chunks = splitMessage(message);
  if (chunks.length === 0) {
    return { success: true, messagesSent: 0 };
  }

  let sent = 0;

  for (let i = 0; i < chunks.length; i++) {
    const payload = {
      content: chunks[i],
      username: options.username,
      avatar_url: options.avatar_url,
    };

    const result = await sendToDiscord(webhookUrl, payload);

    if (result.success) {
      sent++;
    } else if (result.status === 429 && result.retryAfter) {
      // Wait and retry once on rate limit
      await delay(result.retryAfter * 1000);
      const retry = await sendToDiscord(webhookUrl, payload);
      if (retry.success) sent++;
      else return { success: false, messagesSent: sent, error: retry.error };
    } else {
      return { success: false, messagesSent: sent, error: result.error };
    }

    // Small delay between chunks to avoid rate limits
    if (i < chunks.length - 1) {
      await delay(250);
    }
  }

  return { success: true, messagesSent: sent };
}

async function sendEmbeds(
  embeds: Embed[],
  webhookUrl: string,
  options: WebhookOptions,
): Promise<SendResult> {
  const chunks = chunkEmbeds(embeds);
  if (chunks.length === 0) {
    return { success: true, messagesSent: 0 };
  }

  let sent = 0;

  for (let i = 0; i < chunks.length; i++) {
    const payload = {
      embeds: chunks[i],
      content: i === 0
        ? options.content?.slice(0, LIMITS.contentLength)
        : undefined,
      username: options.username,
      avatar_url: options.avatar_url,
    };

    const result = await sendToDiscord(webhookUrl, payload);

    if (result.success) {
      sent++;
    } else if (result.status === 429 && result.retryAfter) {
      await delay(result.retryAfter * 1000);
      const retry = await sendToDiscord(webhookUrl, payload);
      if (retry.success) sent++;
      else return { success: false, messagesSent: sent, error: retry.error };
    } else {
      return { success: false, messagesSent: sent, error: result.error };
    }

    if (i < chunks.length - 1) {
      await delay(250);
    }
  }

  return { success: true, messagesSent: sent };
}

// ============================================================================
// Embed Factory Helpers
// ============================================================================

/** Create a basic embed */
export function createEmbed(
  title?: string,
  description?: string,
  color?: number,
): Embed {
  const embed: Embed = {};
  if (title) embed.title = title;
  if (description) embed.description = description;
  if (color !== undefined) embed.color = color;
  return embed;
}

/** Create an error embed (red) */
export function createErrorEmbed(
  title: string,
  error: string | Error,
  fields?: EmbedField[],
): Embed {
  return {
    title: `❌ ${title}`,
    description: error instanceof Error ? error.message : error,
    color: 0xff0000,
    fields,
    timestamp: new Date().toISOString(),
  };
}

/** Create a success embed (green) */
export function createSuccessEmbed(
  title: string,
  description?: string,
  fields?: EmbedField[],
): Embed {
  return {
    title: `✅ ${title}`,
    description,
    color: 0x00ff00,
    fields,
    timestamp: new Date().toISOString(),
  };
}

/** Create an info embed (blue) */
export function createInfoEmbed(
  title: string,
  description?: string,
  fields?: EmbedField[],
): Embed {
  return {
    title: `ℹ️ ${title}`,
    description,
    color: 0x0099ff,
    fields,
    timestamp: new Date().toISOString(),
  };
}

/** Create a warning embed (yellow) */
export function createWarningEmbed(
  title: string,
  description?: string,
  fields?: EmbedField[],
): Embed {
  return {
    title: `⚠️ ${title}`,
    description,
    color: 0xffcc00,
    fields,
    timestamp: new Date().toISOString(),
  };
}