const { Events } = require("discord.js");
const ticketService = require("../services/ticketService");

module.exports = {
  name: Events.MessageCreate,
  once: false,
  async execute(message) {
    if (!message || message.author?.bot || !message.guildId) return;
    try {
      await ticketService.recordTicketActivity(message);
    } catch (err) {
      console.error("[MessageCreate] Error recordTicketActivity:", err.message);
    }
  },
};
