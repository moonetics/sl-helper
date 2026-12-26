require("dotenv").config();

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

function parsePositiveMs(raw, fallback) {
  if (!raw) return fallback;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
}

const config = {
  token: process.env.DISCORD_TOKEN,
  clientId: process.env.CLIENT_ID,
  guildId: process.env.GUILD_ID || null,
  enableMessageContentIntent: process.env.ENABLE_MESSAGE_CONTENT_INTENT === "true",
  activityName: "SL Members",
  ticketPingRoleId: process.env.TICKET_PING_ROLE_ID?.trim() || null,
  ticketIdleCloseMs: parsePositiveMs(process.env.TICKET_IDLE_CLOSE_MS, SEVEN_DAYS_MS),
  ticketGracePeriodMs: parsePositiveMs(process.env.TICKET_GRACE_PERIOD_MS, TWENTY_FOUR_HOURS_MS),
};

module.exports = { config };
