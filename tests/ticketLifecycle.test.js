const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { afterEach, describe, it } = require("node:test");

const { createTicketStore } = require("../src/services/ticketStore");
const {
  buildClosedTicketControls,
  buildGracePeriodEmbed,
  buildTicketStatusEmbed,
  canAccessTicketControls,
  hasTicketPingRole,
} = require("../src/services/ticketService");
const {
  DEFAULT_ROLE_NAME,
  buildTicketPingRoleOptions,
} = require("../scripts/setup-ticket-ping-role");
const { canBackupChannel } = require("../src/commands/ticket");
const { PermissionFlagsBits } = require("discord.js");

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

describe("sl-helper ticket lifecycle", () => {
  const tempDirs = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempStorePath() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-helper-repo-test-"));
    tempDirs.push(dir);
    return path.join(dir, "tickets.json");
  }

  it("persists open, grace, reopen, and archive transitions across restarts", () => {
    const dbPath = makeTempStorePath();
    const t0 = 1_700_000_000_000;

    const store1 = createTicketStore(dbPath);
    store1.upsertOpenTicket({
      channelId: "ch-1",
      guildId: "g-1",
      creatorId: "u-1",
      ticketCode: "C202648F",
      categoryKey: "commission",
      openCategoryId: "cat-active",
      originalName: "🎫・sl-c202648f",
      now: t0,
    });

    // Touch activity on day 5
    const day5 = t0 + 5 * 24 * 60 * 60 * 1000;
    assert.equal(store1.touchActivity("ch-1", day5), true);

    // Not idle-expired on day 8
    const day8 = t0 + 8 * 24 * 60 * 60 * 1000;
    assert.equal(store1.findExpiredOpenTickets(SEVEN_DAYS_MS, day8).length, 0);

    // Expired on day 12 (7 days after day 5)
    const day12 = day5 + SEVEN_DAYS_MS;
    assert.equal(store1.findExpiredOpenTickets(SEVEN_DAYS_MS, day12).length, 1);

    // Move to CLOSED_GRACE
    const graceEndsAt = day12 + TWENTY_FOUR_HOURS_MS;
    store1.markClosedGrace({
      channelId: "ch-1",
      creatorId: "u-1",
      openCategoryId: "cat-active",
      closedCategoryId: "cat-closed",
      originalName: "🎫・sl-c202648f",
      graceEndsAt,
      graceMessageId: "msg-grace",
      closeReason: "Idle 7 hari",
      closeSource: "AUTO_IDLE_7D",
      now: day12,
    });

    // Simulated bot restart with fresh store instance reading same tickets.json
    const store2 = createTicketStore(dbPath);
    const loaded = store2.getTicket("ch-1");
    assert.ok(loaded);
    assert.equal(loaded.status, "CLOSED_GRACE");
    assert.equal(loaded.graceEndsAt, graceEndsAt);
    assert.equal(store2.findExpiredGraceTickets(graceEndsAt - 1).length, 0);
    assert.equal(store2.findExpiredGraceTickets(graceEndsAt).length, 1);

    // Reopen resets to OPEN
    const reopened = store2.markReopened("ch-1", day12 + 60_000);
    assert.equal(reopened.status, "OPEN");
    assert.equal(reopened.graceEndsAt, null);
    assert.equal(reopened.lastActivityAt, day12 + 60_000);

    // Archive locks final state
    const archived = store2.markArchived("ch-1", day12 + 120_000);
    assert.equal(archived.status, "ARCHIVED");
    assert.equal(store2.markReopened("ch-1", day12 + 180_000), null);
  });

  it("marks accepted/handed-over tickets as CONVERTED so idle sweeper ignores them", () => {
    const dbPath = makeTempStorePath();
    const store = createTicketStore(dbPath);
    const t0 = 1_700_000_000_000;

    store.upsertOpenTicket({
      channelId: "ch-prj",
      guildId: "g-1",
      creatorId: "u-2",
      ticketCode: "PRJ1",
      now: t0,
    });

    assert.equal(store.markConverted("ch-prj", t0 + 1000), true);
    assert.equal(store.findExpiredOpenTickets(SEVEN_DAYS_MS, t0 + 10 * SEVEN_DAYS_MS).length, 0);
  });

  it("builds client-friendly grace period embed without internal jargon and puts Reopen / Archive Now in /controls", () => {
    const graceEndsAt = 1_700_086_400_000;
    const embed = buildGracePeriodEmbed({
      creatorId: "u-1",
      graceEndsAt,
      reason: "Selesai",
      closeSource: "MANUAL",
    }).toJSON();

    assert.equal(embed.title, "🔒 Tiket Telah Ditutup");
    assert.ok(embed.description.includes("tim kami"));
    assert.ok(embed.description.includes("<t:1700086400:R>"));
    assert.ok(embed.description.includes("<t:1700086400:F>"));
    assert.ok(!embed.description.includes("Closed Tickets"));
    assert.ok(!embed.description.includes("Read-Only"));
    assert.ok(embed.fields.some((f) => f.name === "Alasan Penutupan" && f.value === "Selesai"));

    const graceRow = buildClosedTicketControls(true).toJSON();
    assert.deepEqual(
      graceRow.components.map((c) => c.custom_id),
      ["ticket_reopen", "ticket_archive_now", "ticket_transcript", "closed_ticket_delete"]
    );

    const archivedRow = buildClosedTicketControls(false).toJSON();
    assert.deepEqual(
      archivedRow.components.map((c) => c.custom_id),
      ["ticket_transcript", "closed_ticket_delete"]
    );
  });

  it("builds Ticket Ping role payload with Allow anyone to @mention = OFF", () => {
    const opts = buildTicketPingRoleOptions();
    assert.equal(opts.name, DEFAULT_ROLE_NAME);
    assert.equal(opts.mentionable, false);
    assert.equal(opts.hoist, false);
    assert.equal(opts.permissions, 0n);
  });

  it("builds formatted embed for /ticket status", () => {
    const t0 = 1_700_000_000_000;
    const embed = buildTicketStatusEmbed(
      {
        ticketCode: "60C1EF65",
        status: "OPEN",
        creatorId: "u-1",
        lastActivityAt: t0,
      },
      SEVEN_DAYS_MS
    ).toJSON();

    assert.equal(embed.title, "🎫 STATUS TIKET [60C1EF65]");
    assert.ok(embed.fields.some((f) => f.name.includes("Kode Tiket") && f.value === "`60C1EF65`"));
    assert.ok(embed.fields.some((f) => f.name.includes("Auto-Close") && f.value.includes("<t:1700604800:R>")));
  });

  it("allows /ticket backup only for closed or completed channels", () => {
    assert.equal(
      canBackupChannel({ name: "🎫・sl-abc", parent: { name: "🎫・ACTIVE TICKETS" } }, { status: "OPEN" }),
      false
    );
    assert.equal(
      canBackupChannel({ name: "🔒・sl-abc", parent: { name: "📁・CLOSED TICKETS" } }, { status: "CLOSED_GRACE" }),
      true
    );
    assert.equal(
      canBackupChannel({ name: "📁・prj-demo", parent: { name: "📁・COMPLETED PROJECTS" } }, null),
      true
    );
  });

  it("grants ticket access to Manage Channels, Administrator, or Ticket Ping role only", async () => {
    const pingRoleId = "role-ticket-ping";
    const otherRoleId = "role-other";

    const perms = (...flags) => ({
      has: (flag) => flags.includes(flag),
    });

    assert.equal(
      await hasTicketPingRole({ roles: { cache: new Set([pingRoleId]) } }, null, pingRoleId),
      true
    );
    assert.equal(
      await hasTicketPingRole({ roles: [pingRoleId] }, null, pingRoleId),
      true
    );
    assert.equal(
      await hasTicketPingRole({ roles: { cache: new Set([otherRoleId]) } }, null, pingRoleId),
      false
    );

    assert.equal(
      await canAccessTicketControls(
        { memberPermissions: perms(), member: { roles: { cache: new Set([pingRoleId]) } } },
        pingRoleId
      ),
      true
    );
    assert.equal(
      await canAccessTicketControls(
        { memberPermissions: perms(PermissionFlagsBits.ManageChannels), member: { roles: { cache: new Set([otherRoleId]) } } },
        pingRoleId
      ),
      true
    );
    assert.equal(
      await canAccessTicketControls(
        { memberPermissions: perms(PermissionFlagsBits.Administrator), member: { roles: { cache: new Set() } } },
        pingRoleId
      ),
      true
    );
    assert.equal(
      await canAccessTicketControls(
        { memberPermissions: perms(), member: { roles: { cache: new Set([otherRoleId]) } } },
        pingRoleId
      ),
      false
    );
  });
});
