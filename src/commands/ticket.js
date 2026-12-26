const {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} = require("discord.js");
const { config } = require("../config");
const ticketService = require("../services/ticketService");
const ticketStore = require("../services/ticketStore");

function canBackupChannel(channel, ticket) {
  if (!channel) return false;
  if (ticket && (ticket.status === "CLOSED_GRACE" || ticket.status === "ARCHIVED")) {
    return true;
  }
  const parentName = channel.parent?.name || "";
  if (parentName.includes("CLOSED TICKETS") || parentName.includes("COMPLETED PROJECTS")) {
    return true;
  }
  if (/^(🔒・|closed-|📁・)/i.test(channel.name || "")) {
    return true;
  }
  return false;
}

const data = new SlashCommandBuilder()
  .setName("ticket")
  .setDescription("Sistem pembuatan dan panel tiket Sorevi Labs")
  .addSubcommand((sub) =>
    sub
      .setName("panel")
      .setDescription("Pasang panel pembuatan tiket interaktif di channel saat ini")
  )
  .addSubcommand((sub) =>
    sub
      .setName("create")
      .setDescription("Buka tiket manual untuk seorang member (khusus staff)")
      .addUserOption((opt) =>
        opt
          .setName("user")
          .setDescription("Target member yang dibuatkan tiket")
          .setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("status")
      .setDescription("Cek status dan timer countdown tiket di channel ini")
  )
  .addSubcommand((sub) =>
    sub
      .setName("backup")
      .setDescription("Backup transkrip .md untuk tiket yang sudah ditutup atau project selesai")
  );

async function execute(interaction) {
  if (!interaction.inGuild()) {
    return interaction.reply({
      content: "Command ini hanya bisa digunakan di dalam server.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const sub = interaction.options.getSubcommand();

  // 1. SUBCOMMAND: PANEL
  if (sub === "panel") {
    if (!(await ticketService.canAccessTicketControls(interaction))) {
      return interaction.reply({
        content: "Anda membutuhkan permission `Manage Channels` atau role `Ticket Ping` untuk memasang panel tiket.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const embed = ticketService.buildTicketPanelEmbed();
    const components = ticketService.buildTicketPanelComponents();

    await interaction.channel.send({
      embeds: [embed],
      components,
    });

    return interaction.reply({
      content: "Panel tiket berhasil dipasang di channel ini.",
      flags: MessageFlags.Ephemeral,
    });
  }

  // 2. SUBCOMMAND: CREATE (Manual oleh Staff)
  if (sub === "create") {
    if (!(await ticketService.canAccessTicketControls(interaction))) {
      return interaction.reply({
        content: "Anda membutuhkan permission `Manage Channels` atau role `Ticket Ping` untuk membuat tiket manual.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const targetUser = interaction.options.getUser("user");
    const components = ticketService.buildManualTicketButtons(targetUser.id);

    return interaction.reply({
      content: `Pilih kategori tiket yang ingin dibuatkan untuk <@${targetUser.id}>:`,
      components,
      flags: MessageFlags.Ephemeral,
    });
  }

  // 3. SUBCOMMAND: STATUS (Cek timer idle 7d / grace 24h)
  if (sub === "status") {
    const ticket = ticketStore.getTicket(interaction.channelId);
    if (!ticket) {
      return interaction.reply({
        content: "Tidak ditemukan data timer tiket untuk channel ini.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const embed = ticketService.buildTicketStatusEmbed(ticket, config.ticketIdleCloseMs);
    return interaction.reply({
      embeds: [embed],
      flags: MessageFlags.Ephemeral,
    });
  }

  // 4. SUBCOMMAND: BACKUP (Manual transkrip .md hanya untuk tiket/project non-open)
  if (sub === "backup") {
    if (!(await ticketService.canAccessTicketControls(interaction))) {
      return interaction.reply({
        content: "Anda membutuhkan permission `Manage Channels` atau role `Ticket Ping` untuk melakukan backup transkrip.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const ticket = ticketStore.getTicket(interaction.channelId);
    if (!canBackupChannel(interaction.channel, ticket)) {
      return interaction.reply({
        content:
          "Backup transkrip hanya bisa dijalankan di channel yang **sudah ditutup atau selesai** (`CLOSED TICKETS` / `COMPLETED PROJECTS`), bukan pada tiket yang masih `OPEN`.",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const transcriptInfo = await ticketService.exportTranscriptMarkdown(interaction.channel);
      const embed = new EmbedBuilder()
        .setTitle("📑 BACKUP TRANSKRIP BERHASIL")
        .setColor(0x2ecc71)
        .addFields(
          { name: "Channel", value: `<#${interaction.channel.id}>`, inline: true },
          { name: "Total Pesan", value: `${transcriptInfo.count} pesan`, inline: true },
          { name: "File Tersimpan", value: `\`transcripts/${transcriptInfo.fileName}\``, inline: false }
        )
        .setFooter({ text: "Sorevi Labs • Helpdesk & Ticketing" })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    } catch (err) {
      console.error("Gagal backup transkrip:", err);
      return interaction.editReply({
        content: `Gagal melakukan backup transkrip: ${err.message}`,
      });
    }
  }
}

module.exports = {
  data,
  execute,
  canBackupChannel,
};
