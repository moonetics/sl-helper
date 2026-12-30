const fs = require("fs");
const path = require("path");

const DEFAULT_DB_PATH = path.resolve(__dirname, "../data/tickets.json");

function createTicketStore(dbPath = DEFAULT_DB_PATH) {
  function loadAll() {
    try {
      if (!fs.existsSync(dbPath)) {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
        fs.writeFileSync(dbPath, JSON.stringify([], null, 2), "utf-8");
        return [];
      }
      const raw = fs.readFileSync(dbPath, "utf-8").trim();
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      console.error("[TicketStore] Gagal membaca tickets.json:", err.message);
      return [];
    }
  }

  function saveAll(records) {
    try {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const tmpPath = `${dbPath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(records, null, 2), "utf-8");
      fs.renameSync(tmpPath, dbPath);
    } catch (err) {
      console.error("[TicketStore] Gagal menyimpan tickets.json:", err.message);
    }
  }

  function getTicket(channelId) {
    return loadAll().find((t) => t.channelId === channelId) || null;
  }

  function upsertOpenTicket({
    channelId,
    guildId,
    creatorId,
    ticketCode = "",
    categoryKey = "general",
    openCategoryId = null,
    originalName = null,
    buyerName = null,
    customName = null,
    creatorPendingJoin = false,
    createdByStaff = false,
    extraUserIds = [],
    pendingUserIds = [],
    now = Date.now(),
  }) {
    const records = loadAll();
    const existingIndex = records.findIndex((t) => t.channelId === channelId);
    if (existingIndex !== -1) {
      return records[existingIndex];
    }

    const record = {
      channelId,
      guildId,
      creatorId: creatorId || null,
      ticketCode,
      categoryKey,
      openCategoryId,
      closedCategoryId: null,
      originalName,
      buyerName: buyerName || customName || null,
      creatorPendingJoin: Boolean(creatorPendingJoin),
      createdByStaff: Boolean(createdByStaff),
      extraUserIds: Array.from(new Set((extraUserIds || []).filter(Boolean))),
      pendingUserIds: Array.from(new Set((pendingUserIds || []).filter(Boolean))),
      status: "OPEN",
      createdAt: now,
      lastActivityAt: now,
      closedAt: null,
      graceEndsAt: null,
      graceMessageId: null,
      closeReason: null,
      closeSource: null,
      archivedAt: null,
    };

    records.push(record);
    saveAll(records);
    return record;
  }

  function touchActivity(channelId, now = Date.now()) {
    const records = loadAll();
    const ticket = records.find((t) => t.channelId === channelId);
    if (!ticket || ticket.status !== "OPEN") {
      return false;
    }
    ticket.lastActivityAt = Math.max(ticket.lastActivityAt || 0, now);
    saveAll(records);
    return true;
  }

  function markClosedGrace({
    channelId,
    creatorId,
    openCategoryId,
    closedCategoryId,
    originalName,
    graceEndsAt,
    graceMessageId = null,
    closeReason = "",
    closeSource = "MANUAL",
    now = Date.now(),
  }) {
    const records = loadAll();
    let ticket = records.find((t) => t.channelId === channelId);
    if (!ticket) {
      ticket = {
        channelId,
        guildId: null,
        creatorId: creatorId || null,
        ticketCode: "",
        categoryKey: "general",
        openCategoryId: openCategoryId || null,
        closedCategoryId: null,
        originalName: originalName || null,
        status: "OPEN",
        createdAt: now,
        lastActivityAt: now,
        closedAt: null,
        graceEndsAt: null,
        graceMessageId: null,
        closeReason: null,
        closeSource: null,
        archivedAt: null,
      };
      records.push(ticket);
    }

    if (ticket.status === "ARCHIVED" || ticket.status === "CONVERTED") {
      return null;
    }

    if (creatorId) ticket.creatorId = creatorId;
    if (openCategoryId && !ticket.openCategoryId) ticket.openCategoryId = openCategoryId;
    if (originalName && !ticket.originalName) ticket.originalName = originalName;
    ticket.status = "CLOSED_GRACE";
    ticket.closedCategoryId = closedCategoryId || ticket.closedCategoryId;
    ticket.closedAt = now;
    ticket.graceEndsAt = graceEndsAt;
    ticket.graceMessageId = graceMessageId;
    ticket.closeReason = closeReason;
    ticket.closeSource = closeSource;

    saveAll(records);
    return ticket;
  }

  function setGraceMessageId(channelId, messageId) {
    const records = loadAll();
    const ticket = records.find((t) => t.channelId === channelId);
    if (!ticket) return;
    ticket.graceMessageId = messageId;
    saveAll(records);
  }

  function markReopened(channelId, now = Date.now()) {
    const records = loadAll();
    const ticket = records.find((t) => t.channelId === channelId);
    if (!ticket || ticket.status !== "CLOSED_GRACE") {
      return null;
    }

    ticket.status = "OPEN";
    ticket.lastActivityAt = now;
    ticket.closedAt = null;
    ticket.graceEndsAt = null;
    ticket.graceMessageId = null;
    ticket.closeReason = null;
    ticket.closeSource = null;

    saveAll(records);
    return ticket;
  }

  function markArchived(channelId, now = Date.now()) {
    const records = loadAll();
    const ticket = records.find((t) => t.channelId === channelId);
    if (!ticket) return null;
    if (ticket.status === "ARCHIVED" || ticket.status === "CONVERTED") {
      return null;
    }

    ticket.status = "ARCHIVED";
    ticket.archivedAt = now;
    saveAll(records);
    return ticket;
  }

  function markConverted(channelId, now = Date.now()) {
    const records = loadAll();
    const ticket = records.find((t) => t.channelId === channelId);
    if (!ticket) return false;

    ticket.status = "CONVERTED";
    ticket.archivedAt = now;
    saveAll(records);
    return true;
  }

  function setCreatorPendingJoin(channelId, pending) {
    const records = loadAll();
    const ticket = records.find((t) => t.channelId === channelId);
    if (!ticket) return false;
    ticket.creatorPendingJoin = Boolean(pending);
    saveAll(records);
    return true;
  }

  function addExtraUser(channelId, userId, { pendingJoin = false, fallbackMeta = null } = {}) {
    if (!channelId || !userId) return null;
    const records = loadAll();
    let ticket = records.find((t) => t.channelId === channelId);
    if (!ticket && fallbackMeta) {
      const now = Date.now();
      ticket = {
        channelId,
        guildId: fallbackMeta.guildId || null,
        creatorId: fallbackMeta.creatorId || null,
        ticketCode: fallbackMeta.ticketCode || "",
        categoryKey: fallbackMeta.categoryKey || "general",
        openCategoryId: fallbackMeta.openCategoryId || null,
        closedCategoryId: null,
        originalName: fallbackMeta.originalName || null,
        buyerName: fallbackMeta.buyerName || null,
        creatorPendingJoin: false,
        extraUserIds: [],
        pendingUserIds: [],
        status: fallbackMeta.status || "CONVERTED",
        createdAt: now,
        lastActivityAt: now,
        closedAt: null,
        graceEndsAt: null,
        graceMessageId: null,
        closeReason: null,
        closeSource: null,
        archivedAt: null,
      };
      records.push(ticket);
    }
    if (!ticket) return null;

    const extras = new Set(Array.isArray(ticket.extraUserIds) ? ticket.extraUserIds : []);
    extras.add(userId);
    ticket.extraUserIds = Array.from(extras);

    const pendings = new Set(Array.isArray(ticket.pendingUserIds) ? ticket.pendingUserIds : []);
    if (pendingJoin) {
      pendings.add(userId);
    } else {
      pendings.delete(userId);
    }
    ticket.pendingUserIds = Array.from(pendings);

    saveAll(records);
    return ticket;
  }

  function removeExtraUser(channelId, userId) {
    if (!channelId || !userId) return null;
    const records = loadAll();
    const ticket = records.find((t) => t.channelId === channelId);
    if (!ticket) return null;

    ticket.extraUserIds = (Array.isArray(ticket.extraUserIds) ? ticket.extraUserIds : []).filter(
      (id) => id !== userId
    );
    ticket.pendingUserIds = (Array.isArray(ticket.pendingUserIds) ? ticket.pendingUserIds : []).filter(
      (id) => id !== userId
    );

    saveAll(records);
    return ticket;
  }

  function setUserPendingJoin(channelId, userId, pending) {
    const records = loadAll();
    const ticket = records.find((t) => t.channelId === channelId);
    if (!ticket || !userId) return false;
    if (ticket.creatorId === userId) {
      ticket.creatorPendingJoin = Boolean(pending);
    }
    const pendings = new Set(Array.isArray(ticket.pendingUserIds) ? ticket.pendingUserIds : []);
    if (pending) {
      pendings.add(userId);
    } else {
      pendings.delete(userId);
    }
    ticket.pendingUserIds = Array.from(pendings);
    saveAll(records);
    return true;
  }

  function findTicketsByCreator(creatorId, guildId = null) {
    if (!creatorId) return [];
    return loadAll().filter(
      (t) =>
        t.creatorId === creatorId &&
        (!guildId || !t.guildId || t.guildId === guildId) &&
        t.status !== "ARCHIVED"
    );
  }

  function findTicketsByUser(userId, guildId = null) {
    if (!userId) return [];
    return loadAll().filter((t) => {
      if (guildId && t.guildId && t.guildId !== guildId) return false;
      if (t.status === "ARCHIVED") return false;
      const isCreator = t.creatorId === userId;
      const isExtra = Array.isArray(t.extraUserIds) && t.extraUserIds.includes(userId);
      return isCreator || isExtra;
    });
  }

  function findExpiredOpenTickets(idleCloseMs, now = Date.now()) {
    const cutoff = now - idleCloseMs;
    return loadAll().filter(
      (t) => t.status === "OPEN" && typeof t.lastActivityAt === "number" && t.lastActivityAt <= cutoff
    );
  }

  function findExpiredGraceTickets(now = Date.now()) {
    return loadAll().filter(
      (t) =>
        t.status === "CLOSED_GRACE" &&
        typeof t.graceEndsAt === "number" &&
        t.graceEndsAt <= now
    );
  }

  return {
    loadAll,
    getTicket,
    upsertOpenTicket,
    touchActivity,
    markClosedGrace,
    setGraceMessageId,
    markReopened,
    markArchived,
    markConverted,
    setCreatorPendingJoin,
    setUserPendingJoin,
    addExtraUser,
    removeExtraUser,
    findTicketsByCreator,
    findTicketsByUser,
    findExpiredOpenTickets,
    findExpiredGraceTickets,
  };
}

const defaultStore = createTicketStore();

module.exports = {
  createTicketStore,
  ...defaultStore,
};
