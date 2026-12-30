const { EmbedBuilder, Events } = require("discord.js");
const ticketService = require("../services/ticketService");

module.exports = {
  name: Events.GuildMemberAdd,
  once: false,
  async execute(member) {
    const guild = member.guild;

    // 1. Auto-assign role "Sorevi Member" (fallback kompatibel "Sorevi Community")
    try {
      await guild.roles.fetch().catch(() => {});
      const memberRoleKeywords = ["sorevi member", "sorevi community", "community"];
      const communityRole = guild.roles.cache.find((r) => {
        const lower = r.name.toLowerCase();
        return memberRoleKeywords.some((kw) => lower.includes(kw));
      });
      if (communityRole) {
        if (!member.roles.cache.has(communityRole.id)) {
          await member.roles.add(communityRole, "Auto-assign role member baru");
        }
      } else {
        console.warn(
          `[Welcome] Role member default (Sorevi Member / Sorevi Community) tidak ditemukan di server ${guild.name}.`
        );
      }
    } catch (err) {
      console.error(`Gagal auto-assign role member ke ${member.user.tag}:`, err.message);
    }

    // 1b. Auto-grant akses tiket / project yang dibuat sebelum user join server
    try {
      await ticketService.grantPendingTicketsAccess(member);
    } catch (err) {
      console.error(`Gagal auto-grant akses tiket untuk ${member.user.tag}:`, err.message);
    }

    // 2. Kirim Welcome Embed ke channel welcome
    try {
      const welcomeChannel = guild.channels.cache.find(
        (ch) => ch.name.includes("welcome") && ch.isTextBased()
      );

      if (welcomeChannel) {
        const rulesChannel = guild.channels.cache.find(
          (ch) => ch.name.includes("rules") && ch.isTextBased()
        );
        const ticketChannel = guild.channels.cache.find(
          (ch) => ch.name.includes("create-ticket") && ch.isTextBased()
        );

        const welcomeEmbed = new EmbedBuilder()
          .setTitle("SELAMAT DATANG DI SOREVI LABS")
          .setDescription(
            `Halo <@${member.id}> (\`${member.user.tag}\`), selamat datang di **SOREVI LABS** — Roblox Development & Commission Hub.\n\n` +
            `• **Peraturan:** Pastikan membaca ${rulesChannel ? `<#${rulesChannel.id}>` : "peraturan server"} sebelum berinteraksi.\n` +
            `• **Order Project:** Butuh sistem race, obstacle, map, atau model 3D? Buka tiket di ${ticketChannel ? `<#${ticketChannel.id}>` : "#create-ticket"}.\n` +
            `• **Diskusi:** Gabung diskusi bersama sesama developer di channel umum.\n\n` +
            `_Semoga Anda menikmati waktu dan pengalaman berkreasi di sini._`
          )
          .setThumbnail(member.user.displayAvatarURL({ dynamic: true, size: 256 }))
          .setColor(0x00d2d3)
          .setFooter({
            text: `Member #${guild.memberCount} • SOREVI LABS`,
            iconURL: guild.iconURL({ dynamic: true }) || undefined,
          })
          .setTimestamp();

        await welcomeChannel.send({
          content: `Selamat datang <@${member.id}>.`,
          embeds: [welcomeEmbed],
        });
      }
    } catch (err) {
      console.error("Gagal mengirim pesan welcome:", err.message);
    }
  },
};
