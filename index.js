const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  ChannelType,
  PermissionFlagsBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder
} = require('discord.js');
const express = require('express');

// ===== إعداداتك =====
const STAFF_ROLE_ID = '1555497789754974218';
const BANNER_URL =
  'https://cdn.discordapp.com/attachments/1555576062623350914/1585987745581629492/Picsart_26-12-25_14-30-59-347.png?ex=6b2fa9b0&is=6b2e5830&hm=25bbf60810d1ff03740bd217c7578b6d00d9cf18ecd9239b47816cf3ea5d7457&';

const EMOJIS = {
  e1: { id: '1585890764611653712', name: '1111426691680714782', animated: true },
  e2: { id: '1585889331636338699', name: 'ak51', animated: true },
  e3: { id: '1574797251526524959', name: 'C972', animated: true },
  e4: { id: '1574793878844870656', name: 'yxe212', animated: true },
  e5: { id: '1574739421478260857', name: 'hearts_colors', animated: true }
};

const CATEGORIES = {
  help: { label: 'المساعدة', desc: 'طلب المساعدة والدعم', emoji: EMOJIS.e1 },
  admin: { label: 'إدارة عليا', desc: 'لطلب دعم من الإدارة العليا', emoji: EMOJIS.e2 },
  rank: { label: 'شراء رتبة', desc: 'لشراء رتبة موقعة داخل السيرفر', emoji: EMOJIS.e3 },
  partner: { label: 'شراكة & إعلانات', desc: 'لشراء إعلان أو عقد شراكة', emoji: EMOJIS.e4 }
};

const COMPONENTS_V2_FLAG = 1 << 15; // 32768
const EPHEMERAL_FLAG = 1 << 6; // 64

// ===== سيرفر ويب بسيط للاستضافة =====
const app = express();
const PORT = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('Ticket Bot is running!'));
app.listen(PORT, () => console.log(`Web server on ${PORT}`));

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

function buildPanelComponents() {
  return [
    {
      type: 17, // Container
      components: [
        {
          type: 12, // MediaGallery
          items: [{ media: { url: BANNER_URL } }]
        },
        {
          type: 10, // TextDisplay
          content: `# ${EMOJIS.e5.animated ? `<a:${EMOJIS.e5.name}:${EMOJIS.e5.id}>` : ''} مرحبا بك في التذكرة`
        },
        { type: 14, divider: true, spacing: 1 }, // Separator
        {
          type: 10,
          content: 'قم باختيار قسم التذكرة المناسب لك'
        },
        {
          type: 1, // ActionRow
          components: [
            {
              type: 3, // StringSelect
              custom_id: 'ticket_category_select',
              placeholder: 'اختر نوع التذكرة',
              options: Object.entries(CATEGORIES).map(([value, cfg]) => ({
                label: cfg.label,
                description: cfg.desc,
                value,
                emoji: { id: cfg.emoji.id, name: cfg.emoji.name, animated: cfg.emoji.animated }
              }))
            }
          ]
        }
      ]
    }
  ];
}

function buildTicketComponents(ownerId, claimedById = null) {
  const isClaimed = Boolean(claimedById);
  const claimBtn = isClaimed
    ? {
        type: 2,
        style: 2, // Secondary (فضي/رمادي)
        label: 'التكت مستلمة!',
        custom_id: 'ticket_claim',
        disabled: true
      }
    : {
        type: 2,
        style: 3, // Success (أخضر)
        label: 'استلام',
        custom_id: 'ticket_claim',
        disabled: false
      };

  const addUserBtn = {
    type: 2,
    style: 4, // Danger (أحمر)
    label: '+',
    custom_id: 'ticket_add_user'
  };

  const footerText = isClaimed
    ? `منشن الإدارة: <@&${STAFF_ROLE_ID}> | منشن العضو: <@${ownerId}> | المستلم: <@${claimedById}>`
    : `منشن الإدارة: <@&${STAFF_ROLE_ID}> | منشن العضو: <@${ownerId}>`;

  return [
    {
      type: 17, // Container
      components: [
        {
          type: 12,
          items: [{ media: { url: BANNER_URL } }]
        },
        {
          type: 10,
          content: `# ${EMOJIS.e5.animated ? `<a:${EMOJIS.e5.name}:${EMOJIS.e5.id}>` : ''} مرحبا بك في التذكرة`
        },
        { type: 14, divider: true, spacing: 1 },
        {
          type: 1,
          components: [claimBtn, addUserBtn]
        },
        { type: 14, divider: true, spacing: 1 },
        {
          type: 10,
          content: footerText
        }
      ]
    }
  ];
}

async function registerCommands() {
  const cmd = new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('إرسال بانل التذاكر')
    .addChannelOption((opt) =>
      opt
        .setName('chennel')
        .setDescription('الروم الذي سيتم إرسال البانل فيه')
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(true)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels);

  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  await rest.put(Routes.applicationCommands(client.user.id), { body: [cmd.toJSON()] });
  console.log('Registered /ticket');
}

client.once('clientReady', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  await registerCommands();
});

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'ticket') {
      const targetChannel = interaction.options.getChannel('chennel', true);
      await targetChannel.send({
        flags: COMPONENTS_V2_FLAG,
        components: buildPanelComponents()
      });

      await interaction.reply({
        flags: EPHEMERAL_FLAG,
        content: `تم إرسال بانل التذاكر إلى <#${targetChannel.id}>.`
      });
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId === 'ticket_category_select') {
      const key = interaction.values[0];
      const cat = CATEGORIES[key] || CATEGORIES.help;
      const guild = interaction.guild;

      const safeName = `ticket-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'user'}`;

      const ticketChannel = await guild.channels.create({
        name: safeName,
        type: ChannelType.GuildText,
        topic: `owner:${interaction.user.id}|claimed:none`,
        permissionOverwrites: [
          { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
          {
            id: client.user.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
              PermissionFlagsBits.ManageChannels
            ]
          },
          {
            id: interaction.user.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
              PermissionFlagsBits.AttachFiles
            ]
          },
          {
            id: STAFF_ROLE_ID,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
              PermissionFlagsBits.ManageChannels
            ]
          }
        ]
      });

      await ticketChannel.send({
        content: `<@&${STAFF_ROLE_ID}> <@${interaction.user.id}> — القسم: **${cat.label}**`
      });

      await ticketChannel.send({
        flags: COMPONENTS_V2_FLAG,
        components: buildTicketComponents(interaction.user.id, null)
      });

      await interaction.reply({
        flags: EPHEMERAL_FLAG,
        content: `تم فتح تذكرتك: <#${ticketChannel.id}>`
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ticket_claim') {
      const member = interaction.member;
      const isStaff =
        member?.roles?.cache?.has(STAFF_ROLE_ID) ||
        member?.permissions?.has(PermissionFlagsBits.Administrator);

      if (!isStaff) {
        await interaction.reply({
          flags: EPHEMERAL_FLAG,
          content: 'هذا الزر للإدارة فقط.'
        });
        return;
      }

      const topic = interaction.channel.topic || '';
      const ownerMatch = topic.match(/owner:(\d+)/);
      const ownerId = ownerMatch ? ownerMatch[1] : interaction.user.id;

      await interaction.channel.setTopic(`owner:${ownerId}|claimed:${interaction.user.id}`);

      await interaction.update({
        flags: COMPONENTS_V2_FLAG,
        components: buildTicketComponents(ownerId, interaction.user.id)
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ticket_add_user') {
      const modal = new ModalBuilder()
        .setCustomId('ticket_add_user_modal')
        .setTitle('إضافة عضو للتذكرة');

      const input = new TextInputBuilder()
        .setCustomId('target_user_id')
        .setLabel('اكتب ID العضو')
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

      modal.addComponents(new ActionRowBuilder().addComponents(input));
      await interaction.showModal(modal);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === 'ticket_add_user_modal') {
      const userId = interaction.fields.getTextInputValue('target_user_id').trim();
      await interaction.channel.permissionOverwrites.edit(userId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true
      });

      await interaction.reply({
        content: `تمت إضافة <@${userId}> إلى التذكرة بواسطة <@${interaction.user.id}>.`
      });
    }
  } catch (err) {
    console.error(err);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        flags: EPHEMERAL_FLAG,
        content: 'صار خطأ أثناء تنفيذ العملية.'
      }).catch(() => {});
    }
  }
});

client.login(process.env.DISCORD_TOKEN);
