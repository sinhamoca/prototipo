/* ========================================
   KOFFICE TELEGRAM BOT
   Bot interativo com botões para gerenciar clientes
   Inclui session keeper integrado
   
   Uso: pm2 start index.js --name koffice-bot
   ======================================== */

import 'dotenv/config';
import TelegramBot from 'node-telegram-bot-api';
import KofficeSession from './session.js';
import KofficeAPI from './api.js';
import ResellerDatabase from './database.js';
import fs from 'fs';

// ========================================
// CONFIGURAÇÃO
// ========================================
const CONFIG = {
  telegram: {
    token: process.env.TELEGRAM_BOT_TOKEN,
    adminId: parseInt(process.env.TELEGRAM_ADMIN_ID)
  },
  koffice: {
    domain: process.env.KOFFICE_DOMAIN,
    username: process.env.KOFFICE_USERNAME,
    password: process.env.KOFFICE_PASSWORD,
    anticaptchaKey: process.env.ANTICAPTCHA_KEY
  },
  sessionCheckInterval: parseInt(process.env.SESSION_CHECK_INTERVAL) || 120000,
  logFile: process.env.LOG_FILE || 'bot.log'
};

// Validar configuração
function validateConfig() {
  const required = [
    ['TELEGRAM_BOT_TOKEN', CONFIG.telegram.token],
    ['TELEGRAM_ADMIN_ID', CONFIG.telegram.adminId],
    ['KOFFICE_DOMAIN', CONFIG.koffice.domain],
    ['KOFFICE_USERNAME', CONFIG.koffice.username],
    ['KOFFICE_PASSWORD', CONFIG.koffice.password],
    ['ANTICAPTCHA_KEY', CONFIG.koffice.anticaptchaKey]
  ];
  
  const missing = required.filter(([name, value]) => !value);
  
  if (missing.length > 0) {
    console.error('❌ Variáveis de ambiente faltando:');
    missing.forEach(([name]) => console.error(`   - ${name}`));
    console.error('\nCrie um arquivo .env baseado no env.example');
    process.exit(1);
  }
}

// ========================================
// LOGGER
// ========================================
function log(message, type = 'INFO') {
  const timestamp = new Date().toISOString();
  const logLine = `[${timestamp}] [${type}] ${message}`;
  console.log(logLine);
  fs.appendFileSync(CONFIG.logFile, logLine + '\n');
}

// ========================================
// ESTADO DO BOT
// ========================================
const userState = {}; // { odeid: { action: 'search', data: {} } }
const searchResults = {}; // Cache temporário de resultados de busca

// ========================================
// INICIALIZAÇÃO
// ========================================
validateConfig();

const session = new KofficeSession(CONFIG.koffice);
const api = new KofficeAPI(session);
const db = new ResellerDatabase();
const bot = new TelegramBot(CONFIG.telegram.token, { polling: true });

log('Bot iniciando...');

// ========================================
// MIDDLEWARE - VERIFICAR ADMIN
// ========================================
function isAdmin(msg) {
  return msg.from.id === CONFIG.telegram.adminId;
}

function checkAdmin(msg) {
  if (!isAdmin(msg)) {
    bot.sendMessage(msg.chat.id, '⛔ Acesso não autorizado.');
    log(`Acesso negado: ${msg.from.id} (${msg.from.username})`, 'WARNING');
    return false;
  }
  return true;
}

// ========================================
// FORMATAR TEMPO
// ========================================
function formatDuration(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours}h${mins > 0 ? mins + 'min' : ''}`;
}

// ========================================
// MENU PRINCIPAL
// ========================================
async function sendMainMenu(chatId) {
  const info = session.getSessionInfo();
  const stats = db.getStats();
  
  let statusText = '🔴 Desconectado';
  if (info.loggedIn) {
    statusText = `🟢 Ativa (${formatDuration(info.duration)})`;
  }
  
  const text = `
🎛️ *Painel Koffice*
📍 ${CONFIG.koffice.domain}

📡 Sessão: ${statusText}
🔄 Logins: ${info.loginCount}
🏪 Revendedores salvos: ${stats.totalResellers}
  `.trim();
  
  const keyboard = {
    inline_keyboard: [
      [{ text: '🔍 Buscar Cliente', callback_data: 'action_search' }, { text: '🧪 Criar Teste', callback_data: 'action_test' }],
      [{ text: '🏪 Todos os Revendedores', callback_data: 'action_resellers' }],
      [{ text: '📊 Status da Sessão', callback_data: 'action_status' }],
      [{ text: '🔄 Forçar Login', callback_data: 'action_force_login' }]
    ]
  };
  
  await bot.sendMessage(chatId, text, {
    parse_mode: 'Markdown',
    reply_markup: keyboard
  });
}

// ========================================
// COMANDO /start
// ========================================
bot.onText(/\/start/, async (msg) => {
  if (!checkAdmin(msg)) return;
  
  log(`/start de ${msg.from.username}`);
  await sendMainMenu(msg.chat.id);
});

// ========================================
// COMANDO /menu
// ========================================
bot.onText(/\/menu/, async (msg) => {
  if (!checkAdmin(msg)) return;
  await sendMainMenu(msg.chat.id);
});

// ========================================
// INLINE MODE - Busca rápida em qualquer chat
// Atalhos:
//   @bot -c <nome>  = Buscar cliente
//   @bot -r <nome>  = Buscar revenda (futuro)
// ========================================
bot.on('inline_query', async (query) => {
  const userId = query.from.id;
  const queryText = query.query.trim();
  
  // Verificar se é admin
  if (userId !== CONFIG.telegram.adminId) {
    await bot.answerInlineQuery(query.id, [], {
      cache_time: 0,
      switch_pm_text: '⛔ Acesso não autorizado',
      switch_pm_parameter: 'start'
    });
    return;
  }
  
  // Se vazio, mostrar instruções
  if (queryText.length === 0) {
    await bot.answerInlineQuery(query.id, [], {
      cache_time: 0,
      switch_pm_text: '💡 Use: -c nome | -r nome | teste',
      switch_pm_parameter: 'start'
    });
    return;
  }
  
  // Parsear comando
  const match = queryText.match(/^(-[a-z])\s+(.+)$/i);
  
  // ===== TESTE RÁPIDO (apenas "teste" ou "test") =====
  if (queryText.toLowerCase() === 'teste' || queryText.toLowerCase() === 'test') {
    log(`[INLINE] Criando teste rápido por ${query.from.username}`);
    
    try {
      const result = await api.createFastTest();
      
      if (!result.success) {
        await bot.answerInlineQuery(query.id, [], {
          cache_time: 0,
          switch_pm_text: `❌ Erro: ${result.error}`,
          switch_pm_parameter: 'start'
        });
        return;
      }
      
      // Criar mensagem formatada em HTML com code para copiar
      const messageText = `<b>3 horas foi criado com sucesso!</b>

✅👉🏻User: <code>${result.user}</code>
✅👉🏻Password: <code>${result.password}</code>

<b>URL COMPLETA 1:</b>
<code>http://ded35.com/get.php?username=${result.user}&amp;password=${result.password}&amp;type=m3u_plus&amp;output=ts</code>

<b>--SMARTV APLICATIVO--</b>
Nome Aplicativo: <b>LazerPlayer</b>
Apk disponível nas SMARTV: LG , SAMSUNG , ROKU
Basta Digitar o CODIGO :➡ 123 ou 012
Nome Aplicativo: <b>FunPlay</b>
Basta Digitar o CODIGO :➡ 123
Nome Aplicativo: <b>PlaySim</b>
Basta Digitar o CODIGO :➡ 121
Nome Aplicativo: <b>Assist Plus</b>
Basta Digitar o CODIGO :➡ 121

<b>- DNS:</b> <code>64.31.61.14</code> Layout v4
<b>- DNS:</b> <code>103.195.100.208</code> Layout v1

<b>DNS HTTPS Recomendado XC/API:</b> <code>http://ded36.com</code>
<b>DNS HTTPS Recomendado XC/API:</b> <code>http://ded37.com</code>

✅Valid Until: ${result.validUntil}`;
      
      const results = [{
        type: 'article',
        id: `test_${Date.now()}`,
        title: '🧪 Criar Teste Rápido',
        description: `User: ${result.user} | Válido até: ${result.validUntil}`,
        thumb_url: 'https://img.icons8.com/color/96/test-tube.png',
        input_message_content: {
          message_text: messageText,
          parse_mode: 'HTML'
        }
      }];
      
      await bot.answerInlineQuery(query.id, results, {
        cache_time: 0,
        is_personal: true
      });
      
      log(`[INLINE] Teste criado: ${result.user}`);
      
    } catch (error) {
      log(`[INLINE] Erro ao criar teste: ${error.message}`, 'ERROR');
      await bot.answerInlineQuery(query.id, [], {
        cache_time: 0,
        switch_pm_text: '❌ Erro ao criar teste',
        switch_pm_parameter: 'start'
      });
    }
    return;
  }
  
  if (!match) {
    await bot.answerInlineQuery(query.id, [], {
      cache_time: 0,
      switch_pm_text: '💡 Use: -c nome (cliente) ou -r nome (revenda)',
      switch_pm_parameter: 'start'
    });
    return;
  }
  
  const command = match[1].toLowerCase();
  const searchTerm = match[2].trim();
  
  // Verificar termo mínimo
  if (searchTerm.length < 2) {
    await bot.answerInlineQuery(query.id, [], {
      cache_time: 0,
      switch_pm_text: '🔍 Digite pelo menos 2 caracteres...',
      switch_pm_parameter: 'start'
    });
    return;
  }
  
  // ===== BUSCAR CLIENTE (-c) =====
  if (command === '-c') {
    log(`[INLINE] Busca cliente: "${searchTerm}" por ${query.from.username}`);
    
    try {
      const result = await api.searchClients(searchTerm, 20);
      
      if (!result.success || result.clients.length === 0) {
        await bot.answerInlineQuery(query.id, [], {
          cache_time: 0,
          switch_pm_text: `😕 Nenhum cliente encontrado para "${searchTerm}"`,
          switch_pm_parameter: 'start'
        });
        return;
      }
      
      // Criar resultados inline
      const results = result.clients.slice(0, 20).map((client, index) => {
        const statusEmoji = client.status === 'Ativo' ? '✅' : client.status === 'Bloqueado' ? '🔴' : '⚠️';
        
        // Texto que será enviado quando selecionar (HTML)
        const messageText = `👤 <b>${client.name}</b>

🆔 ID: <code>${client.id}</code>
👤 User: <code>${client.username}</code>
🔑 Senha: <code>${client.password}</code>
📅 Validade: ${client.expiresAt}
📺 Telas: ${client.screens}
${statusEmoji} Status: ${client.status}`;
        
        return {
          type: 'article',
          id: `client_${client.id}_${index}`,
          title: `${statusEmoji} ${client.name}`,
          description: `ID: ${client.id} | Validade: ${client.expiresAt}`,
          thumb_url: client.status === 'Ativo' 
            ? 'https://img.icons8.com/color/96/checkmark.png'
            : 'https://img.icons8.com/color/96/cancel.png',
          input_message_content: {
            message_text: messageText,
            parse_mode: 'HTML'
          },
          reply_markup: {
            inline_keyboard: [
              [
                { text: '📨 Enviar Dados', callback_data: `fast_msg_${client.id}` },
                { text: '📅 +1 mês', callback_data: `inline_renew_${client.id}_1` }
              ],
              [
                { text: '🔄 Novo User', callback_data: `reset_user_${client.id}` },
                { text: '🔑 Nova Senha', callback_data: `reset_pass_${client.id}` }
              ],
              [
                { text: '✏️ Editar Nome', callback_data: `edit_name_${client.id}` }
              ]
            ]
          }
        };
      });
      
      await bot.answerInlineQuery(query.id, results, {
        cache_time: 10,
        is_personal: true
      });
      
      log(`[INLINE] Retornados ${results.length} clientes`);
      
    } catch (error) {
      log(`[INLINE] Erro: ${error.message}`, 'ERROR');
      await bot.answerInlineQuery(query.id, [], {
        cache_time: 0,
        switch_pm_text: '❌ Erro na busca',
        switch_pm_parameter: 'start'
      });
    }
    return;
  }
  
  // ===== BUSCAR REVENDA (-r) =====
  if (command === '-r') {
    log(`[INLINE] Busca revendedor: "${searchTerm}" por ${query.from.username}`);
    
    try {
      const result = await api.searchResellers(searchTerm, 20);
      
      if (!result.success || result.resellers.length === 0) {
        await bot.answerInlineQuery(query.id, [], {
          cache_time: 0,
          switch_pm_text: `😕 Nenhum revendedor encontrado para "${searchTerm}"`,
          switch_pm_parameter: 'start'
        });
        return;
      }
      
      // Criar resultados inline
      const results = result.resellers.slice(0, 20).map((reseller, index) => {
        const statusEmoji = reseller.status === 'Ativo' ? '✅' : '🔴';
        
        // Texto que será enviado quando selecionar (HTML)
        const messageText = `🏪 <b>${reseller.username}</b>

🆔 ID: <code>${reseller.id}</code>
📧 Email: ${reseller.email}
💰 Créditos: ${reseller.credits}
👤 Master: ${reseller.master}
📅 Criado: ${reseller.createdAt}
${statusEmoji} Status: ${reseller.status}`;
        
        return {
          type: 'article',
          id: `reseller_${reseller.id}_${index}`,
          title: `${statusEmoji} ${reseller.username}`,
          description: `💰 ${reseller.credits} créditos | Master: ${reseller.master}`,
          thumb_url: 'https://img.icons8.com/color/96/shop.png',
          input_message_content: {
            message_text: messageText,
            parse_mode: 'HTML'
          },
          reply_markup: {
            inline_keyboard: [
              [
                { text: '💰 +10 créditos', callback_data: `inline_credits_${reseller.id}_10` }
              ]
            ]
          }
        };
      });
      
      await bot.answerInlineQuery(query.id, results, {
        cache_time: 10,
        is_personal: true
      });
      
      log(`[INLINE] Retornados ${results.length} revendedores`);
      
    } catch (error) {
      log(`[INLINE] Erro: ${error.message}`, 'ERROR');
      await bot.answerInlineQuery(query.id, [], {
        cache_time: 0,
        switch_pm_text: '❌ Erro na busca',
        switch_pm_parameter: 'start'
      });
    }
    return;
  }
  
  // Comando não reconhecido
  await bot.answerInlineQuery(query.id, [], {
    cache_time: 0,
    switch_pm_text: '❓ Use: -c nome | -r nome | teste',
    switch_pm_parameter: 'start'
  });
});

// ========================================
// CALLBACK PARA RENOVAÇÃO VIA INLINE
// ========================================
bot.on('callback_query', async (query) => {
  const chatId = query.message?.chat?.id;
  const messageId = query.message?.message_id;
  const data = query.data;
  const inlineMessageId = query.inline_message_id; // Para mensagens inline
  
  // Verificar admin
  if (query.from.id !== CONFIG.telegram.adminId) {
    await bot.answerCallbackQuery(query.id, { text: '⛔ Acesso negado' });
    return;
  }
  
  // ===== RENOVAÇÃO VIA INLINE =====
  if (data.startsWith('inline_renew_')) {
    const parts = data.replace('inline_renew_', '').split('_');
    const clientId = parts[0];
    const months = parseInt(parts[1]);
    
    await bot.answerCallbackQuery(query.id, { text: '⏳ Renovando...' });
    
    log(`[INLINE] Renovando cliente ${clientId} por ${months} meses`);
    
    const result = await api.renewClient(clientId, months);
    
    if (result.success) {
      log(`[INLINE] Renovado: ${clientId} por ${months} meses`);
      
      // Atualizar mensagem - modo inline usa inline_message_id
      const currentText = query.message?.text || '';
      const newText = currentText + `\n\n✅ *Renovado +${months} mês(es)!*`;
      
      try {
        if (inlineMessageId) {
          // Mensagem enviada via inline mode
          await bot.editMessageText(newText, {
            inline_message_id: inlineMessageId,
            parse_mode: 'Markdown',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Renovado com sucesso!', callback_data: 'noop' }]
              ]
            }
          });
        } else if (chatId && messageId) {
          // Mensagem normal no chat do bot
          await bot.editMessageText(newText, {
            chat_id: chatId,
            message_id: messageId,
            parse_mode: 'Markdown',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Renovado com sucesso!', callback_data: 'noop' }]
              ]
            }
          });
        } else {
          // Fallback: só mostrar popup de sucesso
          await bot.answerCallbackQuery(query.id, { 
            text: `✅ Cliente ${clientId} renovado por ${months} mês(es)!`,
            show_alert: true 
          });
        }
      } catch (e) {
        log(`[INLINE] Erro ao editar mensagem: ${e.message}`, 'WARNING');
        // Já mostrou o answerCallbackQuery, então tá ok
      }
    } else {
      await bot.answerCallbackQuery(query.id, { 
        text: `❌ Erro: ${result.error}`,
        show_alert: true 
      });
    }
    
    return;
  }
  
  // ===== NOOP (botão desabilitado) =====
  if (data === 'noop') {
    await bot.answerCallbackQuery(query.id);
    return;
  }
  
  // ===== ENVIAR DADOS DO CLIENTE (FAST MESSAGE) =====
  if (data.startsWith('fast_msg_')) {
    const clientId = data.replace('fast_msg_', '');
    
    await bot.answerCallbackQuery(query.id, { text: '📨 Obtendo dados...' });
    
    log(`[INLINE] Obtendo mensagem rápida do cliente ${clientId}`);
    
    const result = await api.getClientFastMessage(clientId);
    
    if (result.success) {
      log(`[INLINE] Mensagem obtida: ${clientId}`);
      
      // Criar mensagem formatada com code para copiar
      const text = `<b>Dados do Cliente</b>

✅👉🏻User: <code>${result.user}</code>
✅👉🏻Password: <code>${result.password}</code>

<b>URL COMPLETA 1:</b>
<code>${result.m3uUrl || `http://ded35.com/get.php?username=${result.user}&amp;password=${result.password}&amp;type=m3u_plus&amp;output=ts`}</code>

<b>--SMARTV APLICATIVO--</b>
Nome Aplicativo: <b>LazerPlayer</b>
Apk disponível nas SMARTV: LG , SAMSUNG , ROKU
Basta Digitar o CODIGO :➡ 123 ou 012
Nome Aplicativo: <b>FunPlay</b>
Basta Digitar o CODIGO :➡ 123
Nome Aplicativo: <b>PlaySim</b>
Basta Digitar o CODIGO :➡ 121
Nome Aplicativo: <b>Assist Plus</b>
Basta Digitar o CODIGO :➡ 121

<b>- DNS:</b> <code>64.31.61.14</code> Layout v4
<b>- DNS:</b> <code>103.195.100.208</code> Layout v1

<b>DNS HTTPS Recomendado XC/API:</b> <code>http://ded36.com</code>
<b>DNS HTTPS Recomendado XC/API:</b> <code>http://ded37.com</code>

✅Valid Until: ${result.validUntil}`;
      
      try {
        if (inlineMessageId) {
          await bot.editMessageText(text, {
            inline_message_id: inlineMessageId,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Dados enviados!', callback_data: 'noop' }]
              ]
            }
          });
        } else if (chatId && messageId) {
          await bot.editMessageText(text, {
            chat_id: chatId,
            message_id: messageId,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Dados enviados!', callback_data: 'noop' }]
              ]
            }
          });
        }
      } catch (e) {
        log(`[INLINE] Erro ao editar mensagem: ${e.message}`, 'WARNING');
        // Tenta enviar nova mensagem
        if (chatId) {
          await bot.sendMessage(chatId, text, { parse_mode: 'HTML' });
        }
      }
    } else {
      await bot.answerCallbackQuery(query.id, { 
        text: `❌ Erro: ${result.error}`,
        show_alert: true 
      });
    }
    
    return;
  }
  
  // ===== RESETAR USERNAME =====
  if (data.startsWith('reset_user_')) {
    const clientId = data.replace('reset_user_', '');
    
    await bot.answerCallbackQuery(query.id, { text: '🔄 Gerando novo usuário...' });
    
    log(`[INLINE] Resetando username do cliente ${clientId}`);
    
    const result = await api.resetClientAttribute(clientId, 'username');
    
    if (result.success) {
      log(`[INLINE] Username resetado: ${result.newValue}`);
      
      const text = `✅ <b>Novo Usuário Gerado!</b>

🆔 Cliente: <code>${clientId}</code>
👤 Novo User: <code>${result.newValue}</code>

<i>O usuário foi alterado com sucesso.</i>`;
      
      try {
        if (inlineMessageId) {
          await bot.editMessageText(text, {
            inline_message_id: inlineMessageId,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Usuário alterado!', callback_data: 'noop' }]
              ]
            }
          });
        } else if (chatId && messageId) {
          await bot.editMessageText(text, {
            chat_id: chatId,
            message_id: messageId,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Usuário alterado!', callback_data: 'noop' }]
              ]
            }
          });
        }
      } catch (e) {
        log(`[INLINE] Erro ao editar: ${e.message}`, 'WARNING');
        await bot.answerCallbackQuery(query.id, { 
          text: `✅ Novo user: ${result.newValue}`,
          show_alert: true 
        });
      }
    } else {
      await bot.answerCallbackQuery(query.id, { 
        text: `❌ Erro: ${result.error}`,
        show_alert: true 
      });
    }
    
    return;
  }
  
  // ===== RESETAR PASSWORD =====
  if (data.startsWith('reset_pass_')) {
    const clientId = data.replace('reset_pass_', '');
    
    await bot.answerCallbackQuery(query.id, { text: '🔑 Gerando nova senha...' });
    
    log(`[INLINE] Resetando password do cliente ${clientId}`);
    
    const result = await api.resetClientAttribute(clientId, 'password');
    
    if (result.success) {
      log(`[INLINE] Password resetado: ${result.newValue}`);
      
      const text = `✅ <b>Nova Senha Gerada!</b>

🆔 Cliente: <code>${clientId}</code>
🔑 Nova Senha: <code>${result.newValue}</code>

<i>A senha foi alterada com sucesso.</i>`;
      
      try {
        if (inlineMessageId) {
          await bot.editMessageText(text, {
            inline_message_id: inlineMessageId,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Senha alterada!', callback_data: 'noop' }]
              ]
            }
          });
        } else if (chatId && messageId) {
          await bot.editMessageText(text, {
            chat_id: chatId,
            message_id: messageId,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Senha alterada!', callback_data: 'noop' }]
              ]
            }
          });
        }
      } catch (e) {
        log(`[INLINE] Erro ao editar: ${e.message}`, 'WARNING');
        await bot.answerCallbackQuery(query.id, { 
          text: `✅ Nova senha: ${result.newValue}`,
          show_alert: true 
        });
      }
    } else {
      await bot.answerCallbackQuery(query.id, { 
        text: `❌ Erro: ${result.error}`,
        show_alert: true 
      });
    }
    
    return;
  }
  
  // ===== EDITAR NOME DO CLIENTE =====
  if (data.startsWith('edit_name_')) {
    const clientId = data.replace('edit_name_', '');
    
    await bot.answerCallbackQuery(query.id);
    
    // Para inline mode, chatId vem do from.id
    const targetChatId = chatId || query.from.id;
    
    // Salvar estado para aguardar novo nome
    userState[targetChatId] = { 
      action: 'waiting_new_name', 
      clientId,
      inlineMessageId,
      originalMessageId: messageId
    };
    
    // Enviar mensagem pedindo o novo nome
    await bot.sendMessage(targetChatId, `✏️ <b>Editar Nome do Cliente</b>\n\n🆔 Cliente: <code>${clientId}</code>\n\nDigite o novo nome para o cliente:`, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '❌ Cancelar', callback_data: 'action_cancel' }]
        ]
      }
    });
    
    return;
  }
  
  // ===== ADICIONAR CRÉDITOS VIA INLINE =====
  if (data.startsWith('inline_credits_')) {
    const parts = data.replace('inline_credits_', '').split('_');
    const resellerId = parts[0];
    const credits = parseInt(parts[1]);
    
    await bot.answerCallbackQuery(query.id, { text: '⏳ Adicionando créditos...' });
    
    log(`[INLINE] Adicionando ${credits} créditos ao revendedor ${resellerId}`);
    
    const result = await api.addCredits(resellerId, credits);
    
    if (result.success) {
      log(`[INLINE] Créditos adicionados: ${resellerId} +${credits}`);
      
      // ========================================
      // SALVAR REVENDEDOR AUTOMATICAMENTE NO BANCO
      // ========================================
      // Extrair dados do revendedor da mensagem original
      const msgText = query.message?.text || '';
      const usernameMatch = msgText.match(/🏪 \*(.+)\*/);
      const emailMatch = msgText.match(/📧 Email: (.+)/);
      const creditsMatch = msgText.match(/💰 Créditos: (\d+)/);
      const masterMatch = msgText.match(/👤 Master: (.+)/);
      const statusMatch = msgText.match(/([✅🔴]) Status: (.+)/);
      
      const resellerData = {
        id: resellerId,
        username: usernameMatch ? usernameMatch[1] : `Revendedor_${resellerId}`,
        email: emailMatch ? emailMatch[1] : '',
        credits: creditsMatch ? parseInt(creditsMatch[1]) + credits : credits,
        master: masterMatch ? masterMatch[1] : '',
        status: statusMatch ? statusMatch[2] : 'Ativo'
      };
      
      db.saveReseller(resellerData, credits);
      log(`[INLINE] Revendedor ${resellerData.username} salvo no banco`);
      // ========================================
      
      // Atualizar mensagem
      const currentText = query.message?.text || '';
      const newText = currentText + `\n\n✅ *+${credits} créditos adicionados!*\n💾 _Salvo nos favoritos_`;
      
      try {
        if (inlineMessageId) {
          await bot.editMessageText(newText, {
            inline_message_id: inlineMessageId,
            parse_mode: 'Markdown',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Créditos adicionados!', callback_data: 'noop' }]
              ]
            }
          });
        } else if (chatId && messageId) {
          await bot.editMessageText(newText, {
            chat_id: chatId,
            message_id: messageId,
            parse_mode: 'Markdown',
            reply_markup: {
              inline_keyboard: [
                [{ text: '✅ Créditos adicionados!', callback_data: 'noop' }]
              ]
            }
          });
        } else {
          await bot.answerCallbackQuery(query.id, { 
            text: `✅ +${credits} créditos adicionados ao revendedor ${resellerId}!`,
            show_alert: true 
          });
        }
      } catch (e) {
        log(`[INLINE] Erro ao editar mensagem: ${e.message}`, 'WARNING');
      }
    } else {
      await bot.answerCallbackQuery(query.id, { 
        text: `❌ Erro: ${result.error}`,
        show_alert: true 
      });
    }
    
    return;
  }
  
  // ===== BUSCAR CLIENTE =====
  if (data === 'action_search') {
    await bot.answerCallbackQuery(query.id);
    userState[chatId] = { action: 'waiting_search' };
    await bot.editMessageText('🔍 *Buscar Cliente*\n\nDigite o nome do cliente:', {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[{ text: '❌ Cancelar', callback_data: 'action_cancel' }]]
      }
    });
  }
  
  // ===== LISTAR REVENDEDORES SALVOS =====
  else if (data === 'action_resellers') {
    await bot.answerCallbackQuery(query.id);
    
    const resellers = db.getAllResellers();
    
    if (resellers.length === 0) {
      await bot.editMessageText('🏪 *Revendedores Salvos*\n\n😕 Nenhum revendedor salvo ainda.\n\nUse o inline mode para fazer uma recarga:\n`@seubot -r nome`\n\nOs revendedores serão salvos automaticamente!', {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'action_menu' }]]
        }
      });
      return;
    }
    
    // Criar botões para cada revendedor (máximo 10 por página)
    const buttons = resellers.slice(0, 10).map(r => {
      const statusEmoji = r.status === 'Ativo' ? '✅' : '🔴';
      return [{ 
        text: `${statusEmoji} ${r.username} (💰${r.credits})`, 
        callback_data: `saved_reseller_${r.id}` 
      }];
    });
    
    buttons.push([{ text: '🏠 Menu', callback_data: 'action_menu' }]);
    
    const stats = db.getStats();
    
    await bot.editMessageText(`🏪 *Revendedores Salvos* (${resellers.length})\n\n📊 Total recarregado: ${stats.totalCreditsRecharged} créditos\n🔄 Total de recargas: ${stats.totalRecharges}\n\nSelecione um revendedor:`, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: buttons }
    });
  }
  
  // ===== SELECIONAR REVENDEDOR SALVO =====
  else if (data.startsWith('saved_reseller_')) {
    await bot.answerCallbackQuery(query.id);
    const resellerId = data.replace('saved_reseller_', '');
    const reseller = db.getResellerById(resellerId);
    
    if (!reseller) {
      await bot.editMessageText('❌ Revendedor não encontrado.', {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: {
          inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'action_menu' }]]
        }
      });
      return;
    }
    
    const statusEmoji = reseller.status === 'Ativo' ? '✅' : '🔴';
    const lastRecharge = reseller.last_recharge_at 
      ? new Date(reseller.last_recharge_at).toLocaleString('pt-BR')
      : 'Nunca';
    
    const text = `
🏪 *${reseller.username}*

🆔 ID: \`${reseller.id}\`
💰 Créditos: ${reseller.credits}
📧 Email: ${reseller.email || 'N/A'}
👤 Master: ${reseller.master || 'N/A'}
${statusEmoji} Status: ${reseller.status}

📊 *Estatísticas:*
🔄 Recargas: ${reseller.recharge_count}
💵 Total recarregado: ${reseller.total_recharged}
🕐 Última recarga: ${lastRecharge}

*Adicionar créditos:*
    `.trim();
    
    await bot.editMessageText(text, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '+10', callback_data: `quick_credits_${reseller.id}_10` },
            { text: '+50', callback_data: `quick_credits_${reseller.id}_50` },
            { text: '+100', callback_data: `quick_credits_${reseller.id}_100` }
          ],
          [
            { text: '+500', callback_data: `quick_credits_${reseller.id}_500` },
            { text: '+1000', callback_data: `quick_credits_${reseller.id}_1000` }
          ],
          [
            { text: '✏️ Outro valor', callback_data: `custom_credits_${reseller.id}` }
          ],
          [
            { text: '🗑️ Remover', callback_data: `remove_reseller_${reseller.id}` },
            { text: '🔙 Voltar', callback_data: 'action_resellers' }
          ]
        ]
      }
    });
  }
  
  // ===== RECARGA RÁPIDA DO MENU =====
  else if (data.startsWith('quick_credits_')) {
    const parts = data.replace('quick_credits_', '').split('_');
    const resellerId = parts[0];
    const credits = parseInt(parts[1]);
    
    await bot.answerCallbackQuery(query.id, { text: '⏳ Adicionando créditos...' });
    
    const reseller = db.getResellerById(resellerId);
    
    log(`[MENU] Adicionando ${credits} créditos ao revendedor ${resellerId}`);
    
    const result = await api.addCredits(resellerId, credits);
    
    if (result.success) {
      // Atualizar no banco
      db.updateCreditsAfterRecharge(resellerId, credits);
      
      log(`[MENU] Créditos adicionados: ${resellerId} +${credits}`);
      
      const updatedReseller = db.getResellerById(resellerId);
      
      await bot.editMessageText(`✅ *Recarga realizada!*\n\n🏪 ${reseller?.username || resellerId}\n💰 +${credits} créditos\n\n📊 Novo saldo estimado: ${updatedReseller?.credits || '?'}`, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔄 Mais créditos', callback_data: `saved_reseller_${resellerId}` }],
            [{ text: '🏪 Revendedores', callback_data: 'action_resellers' }, { text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    } else {
      await bot.editMessageText(`❌ *Erro na recarga*\n\n${result.error}`, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔄 Tentar novamente', callback_data: `quick_credits_${resellerId}_${credits}` }],
            [{ text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    }
  }
  
  // ===== VALOR CUSTOMIZADO =====
  else if (data.startsWith('custom_credits_')) {
    await bot.answerCallbackQuery(query.id);
    const resellerId = data.replace('custom_credits_', '');
    const reseller = db.getResellerById(resellerId);
    
    userState[chatId] = { action: 'waiting_custom_credits', resellerId, reseller };
    
    await bot.editMessageText(`✏️ *Valor Customizado*\n\n🏪 Revendedor: ${reseller?.username || resellerId}\n\nDigite a quantidade de créditos:`, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[{ text: '❌ Cancelar', callback_data: `saved_reseller_${resellerId}` }]]
      }
    });
  }
  
  // ===== REMOVER REVENDEDOR =====
  else if (data.startsWith('remove_reseller_')) {
    await bot.answerCallbackQuery(query.id);
    const resellerId = data.replace('remove_reseller_', '');
    const reseller = db.getResellerById(resellerId);
    
    await bot.editMessageText(`🗑️ *Confirmar Remoção*\n\nRemover o revendedor *${reseller?.username || resellerId}* da lista de salvos?\n\n⚠️ Isso não afeta o painel Koffice, apenas remove da sua lista rápida.`, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ Sim, remover', callback_data: `confirm_remove_${resellerId}` },
            { text: '❌ Não', callback_data: `saved_reseller_${resellerId}` }
          ]
        ]
      }
    });
  }
  
  // ===== CONFIRMAR REMOÇÃO =====
  else if (data.startsWith('confirm_remove_')) {
    await bot.answerCallbackQuery(query.id, { text: '🗑️ Removido!' });
    const resellerId = data.replace('confirm_remove_', '');
    
    db.removeReseller(resellerId);
    
    await bot.editMessageText('✅ Revendedor removido da lista!', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: {
        inline_keyboard: [[{ text: '🏪 Revendedores', callback_data: 'action_resellers' }, { text: '🏠 Menu', callback_data: 'action_menu' }]]
      }
    });
  }
  
  // ===== CRIAR TESTE =====
  else if (data === 'action_test') {
    await bot.answerCallbackQuery(query.id, { text: '🧪 Criando teste...' });
    
    await bot.editMessageText('⏳ <b>Criando teste rápido...</b>', {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'HTML'
    });
    
    const result = await api.createFastTest();
    
    if (result.success) {
      log(`[MENU] Teste criado: ${result.user}`);
      
      const text = `<b>3 horas foi criado com sucesso!</b>

✅👉🏻User: <code>${result.user}</code>
✅👉🏻Password: <code>${result.password}</code>

<b>URL COMPLETA 1:</b>
<code>http://ded35.com/get.php?username=${result.user}&amp;password=${result.password}&amp;type=m3u_plus&amp;output=ts</code>

<b>--SMARTV APLICATIVO--</b>
Nome Aplicativo: <b>LazerPlayer</b>
Apk disponível nas SMARTV: LG , SAMSUNG , ROKU
Basta Digitar o CODIGO :➡ 123 ou 012
Nome Aplicativo: <b>FunPlay</b>
Basta Digitar o CODIGO :➡ 123
Nome Aplicativo: <b>PlaySim</b>
Basta Digitar o CODIGO :➡ 121
Nome Aplicativo: <b>Assist Plus</b>
Basta Digitar o CODIGO :➡ 121

<b>- DNS:</b> <code>64.31.61.14</code> Layout v4
<b>- DNS:</b> <code>103.195.100.208</code> Layout v1

<b>DNS HTTPS Recomendado XC/API:</b> <code>http://ded36.com</code>
<b>DNS HTTPS Recomendado XC/API:</b> <code>http://ded37.com</code>

✅Valid Until: ${result.validUntil}`;
      
      await bot.editMessageText(text, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🧪 Criar outro teste', callback_data: 'action_test' }],
            [{ text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    } else {
      await bot.editMessageText(`❌ <b>Erro ao criar teste</b>\n\n${result.error}`, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔄 Tentar novamente', callback_data: 'action_test' }],
            [{ text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    }
  }
  
  // ===== STATUS =====
  else if (data === 'action_status') {
    await bot.answerCallbackQuery(query.id);
    const info = session.getSessionInfo();
    
    let text = '📊 *Status da Sessão*\n\n';
    text += `📡 Status: ${info.loggedIn ? '🟢 Ativa' : '🔴 Inativa'}\n`;
    text += `⏱️ Duração: ${formatDuration(info.duration)}\n`;
    text += `🔄 Total de logins: ${info.loginCount}\n`;
    
    if (info.sessionStart) {
      text += `🕐 Início: ${info.sessionStart.toLocaleString('pt-BR')}\n`;
    }
    if (info.lastCheck) {
      text += `✅ Último check: ${info.lastCheck.toLocaleString('pt-BR')}\n`;
    }
    
    await bot.editMessageText(text, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'action_menu' }]]
      }
    });
  }
  
  // ===== FORÇAR LOGIN =====
  else if (data === 'action_force_login') {
    await bot.answerCallbackQuery(query.id);
    await bot.editMessageText('🔄 *Fazendo login...*\n\nIsso pode levar até 2 minutos se precisar resolver captcha.', {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown'
    });
    
    try {
      await session.login();
      await bot.editMessageText('✅ *Login realizado com sucesso!*', {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'action_menu' }]]
        }
      });
    } catch (error) {
      await bot.editMessageText(`❌ *Erro no login:*\n\n${error.message}`, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[{ text: '🔄 Tentar novamente', callback_data: 'action_force_login' }, { text: '🏠 Menu', callback_data: 'action_menu' }]]
        }
      });
    }
  }
  
  // ===== MENU =====
  else if (data === 'action_menu') {
    await bot.answerCallbackQuery(query.id);
    delete userState[chatId];
    
    const info = session.getSessionInfo();
    const stats = db.getStats();
    let statusText = info.loggedIn ? `🟢 Ativa (${formatDuration(info.duration)})` : '🔴 Desconectado';
    
    await bot.editMessageText(`
🎛️ *Painel Koffice*
📍 ${CONFIG.koffice.domain}

📡 Sessão: ${statusText}
🔄 Logins: ${info.loginCount}
🏪 Revendedores salvos: ${stats.totalResellers}
    `.trim(), {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔍 Buscar Cliente', callback_data: 'action_search' }, { text: '🧪 Criar Teste', callback_data: 'action_test' }],
          [{ text: '🏪 Todos os Revendedores', callback_data: 'action_resellers' }],
          [{ text: '📊 Status da Sessão', callback_data: 'action_status' }],
          [{ text: '🔄 Forçar Login', callback_data: 'action_force_login' }]
        ]
      }
    });
  }
  
  // ===== CANCELAR =====
  else if (data === 'action_cancel') {
    await bot.answerCallbackQuery(query.id);
    delete userState[chatId];
    await bot.deleteMessage(chatId, messageId);
    await sendMainMenu(chatId);
  }
  
  // ===== SELECIONAR CLIENTE =====
  else if (data.startsWith('select_client_')) {
    await bot.answerCallbackQuery(query.id);
    const index = parseInt(data.replace('select_client_', ''));
    const results = searchResults[chatId];
    
    if (!results || !results[index]) {
      await bot.sendMessage(chatId, '❌ Cliente não encontrado. Faça uma nova busca.');
      return;
    }
    
    const client = results[index];
    userState[chatId] = { action: 'selected_client', client };
    
    const statusEmoji = client.status === 'Ativo' ? '✅' : client.status === 'Bloqueado' ? '🔴' : '⚠️';
    
    const text = `
👤 *${client.name}*

🆔 ID: \`${client.id}\`
👤 User: \`${client.username}\`
🔑 Senha: \`${client.password}\`
📅 Validade: ${client.expiresAt}
📺 Telas: ${client.screens}
${statusEmoji} Status: ${client.status}

*Renovar por quantos meses?*
    `.trim();
    
    await bot.editMessageText(text, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '1', callback_data: 'renew_1' },
            { text: '2', callback_data: 'renew_2' },
            { text: '3', callback_data: 'renew_3' }
          ],
          [
            { text: '6', callback_data: 'renew_6' },
            { text: '12', callback_data: 'renew_12' }
          ],
          [{ text: '❌ Cancelar', callback_data: 'action_cancel' }]
        ]
      }
    });
  }
  
  // ===== RENOVAR =====
  else if (data.startsWith('renew_')) {
    await bot.answerCallbackQuery(query.id, { text: '⏳ Renovando...' });
    const months = parseInt(data.replace('renew_', ''));
    const state = userState[chatId];
    
    if (!state || !state.client) {
      await bot.sendMessage(chatId, '❌ Nenhum cliente selecionado. Faça uma nova busca.');
      return;
    }
    
    const client = state.client;
    
    await bot.editMessageText(`⏳ *Renovando ${client.name}...*\n\nPor ${months} mês(es)...`, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown'
    });
    
    const result = await api.renewClient(client.id, months);
    
    if (result.success) {
      log(`Renovado: ${client.name} (${client.id}) por ${months} meses`);
      
      await bot.editMessageText(`
✅ *Renovado com sucesso!*

👤 Cliente: ${client.name}
🆔 ID: ${client.id}
📅 Adicionado: ${months} mês(es)
      `.trim(), {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔍 Buscar outro', callback_data: 'action_search' }],
            [{ text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    } else {
      await bot.editMessageText(`
❌ *Erro na renovação*

${result.error}
      `.trim(), {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔄 Tentar novamente', callback_data: `renew_${months}` }],
            [{ text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    }
    
    delete userState[chatId];
  }
});

// ========================================
// MENSAGENS DE TEXTO (BUSCA)
// ========================================
bot.on('message', async (msg) => {
  if (!msg.text || msg.text.startsWith('/')) return;
  if (!checkAdmin(msg)) return;
  
  const chatId = msg.chat.id;
  const state = userState[chatId];
  
  // Esperando termo de busca
  if (state && state.action === 'waiting_search') {
    const searchTerm = msg.text.trim();
    
    if (searchTerm.length < 2) {
      await bot.sendMessage(chatId, '⚠️ Digite pelo menos 2 caracteres.');
      return;
    }
    
    const statusMsg = await bot.sendMessage(chatId, `🔍 Buscando "${searchTerm}"...`);
    
    const result = await api.searchClients(searchTerm);
    
    if (!result.success) {
      await bot.editMessageText(`❌ Erro na busca: ${result.error}`, {
        chat_id: chatId,
        message_id: statusMsg.message_id,
        reply_markup: {
          inline_keyboard: [[{ text: '🔄 Tentar novamente', callback_data: 'action_search' }, { text: '🏠 Menu', callback_data: 'action_menu' }]]
        }
      });
      return;
    }
    
    if (result.clients.length === 0) {
      await bot.editMessageText(`😕 Nenhum cliente encontrado para "${searchTerm}"`, {
        chat_id: chatId,
        message_id: statusMsg.message_id,
        reply_markup: {
          inline_keyboard: [[{ text: '🔍 Nova busca', callback_data: 'action_search' }, { text: '🏠 Menu', callback_data: 'action_menu' }]]
        }
      });
      return;
    }
    
    // Salvar resultados
    searchResults[chatId] = result.clients;
    
    // Criar botões para cada cliente
    const buttons = result.clients.slice(0, 8).map((client, index) => {
      const statusIcon = client.status === 'Ativo' ? '✅' : client.status === 'Bloqueado' ? '🔴' : '⚠️';
      const shortName = client.name.length > 25 ? client.name.substring(0, 25) + '...' : client.name;
      return [{ text: `${statusIcon} ${shortName} - ${client.expiresAt.split(' ')[0]}`, callback_data: `select_client_${index}` }];
    });
    
    buttons.push([{ text: '❌ Cancelar', callback_data: 'action_cancel' }]);
    
    await bot.editMessageText(`🔍 *Encontrados ${result.clients.length} clientes:*\n\nSelecione um:`, {
      chat_id: chatId,
      message_id: statusMsg.message_id,
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: buttons }
    });
    
    delete userState[chatId];
  }
  
  // Esperando valor customizado de créditos
  else if (state && state.action === 'waiting_custom_credits') {
    const credits = parseInt(msg.text.trim());
    
    if (isNaN(credits) || credits <= 0) {
      await bot.sendMessage(chatId, '⚠️ Digite um número válido maior que zero.');
      return;
    }
    
    if (credits > 10000) {
      await bot.sendMessage(chatId, '⚠️ Valor máximo: 10.000 créditos.');
      return;
    }
    
    const { resellerId, reseller } = state;
    delete userState[chatId];
    
    const statusMsg = await bot.sendMessage(chatId, `⏳ Adicionando ${credits} créditos a ${reseller?.username || resellerId}...`);
    
    log(`[MENU] Adicionando ${credits} créditos (customizado) ao revendedor ${resellerId}`);
    
    const result = await api.addCredits(resellerId, credits);
    
    if (result.success) {
      db.updateCreditsAfterRecharge(resellerId, credits);
      log(`[MENU] Créditos adicionados: ${resellerId} +${credits}`);
      
      await bot.editMessageText(`✅ *Recarga realizada!*\n\n🏪 ${reseller?.username || resellerId}\n💰 +${credits} créditos`, {
        chat_id: chatId,
        message_id: statusMsg.message_id,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔄 Mais créditos', callback_data: `saved_reseller_${resellerId}` }],
            [{ text: '🏪 Revendedores', callback_data: 'action_resellers' }, { text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    } else {
      await bot.editMessageText(`❌ *Erro na recarga*\n\n${result.error}`, {
        chat_id: chatId,
        message_id: statusMsg.message_id,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔄 Tentar novamente', callback_data: `custom_credits_${resellerId}` }],
            [{ text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    }
  }
  
  // Esperando novo nome do cliente
  else if (state && state.action === 'waiting_new_name') {
    const newName = msg.text.trim();
    
    if (newName.length < 1) {
      await bot.sendMessage(chatId, '⚠️ Digite um nome válido.');
      return;
    }
    
    if (newName.length > 100) {
      await bot.sendMessage(chatId, '⚠️ Nome muito longo. Máximo 100 caracteres.');
      return;
    }
    
    const { clientId } = state;
    delete userState[chatId];
    
    const statusMsg = await bot.sendMessage(chatId, `⏳ Alterando nome do cliente ${clientId}...`);
    
    log(`[EDIT] Alterando nome do cliente ${clientId} para: ${newName}`);
    
    const result = await api.editClientNotes(clientId, newName);
    
    if (result.success) {
      log(`[EDIT] Nome alterado: ${clientId} -> ${newName}`);
      
      await bot.editMessageText(`✅ <b>Nome Alterado!</b>\n\n🆔 Cliente: <code>${clientId}</code>\n✏️ Novo Nome: <b>${newName}</b>\n\n<i>O nome foi alterado com sucesso.</i>`, {
        chat_id: chatId,
        message_id: statusMsg.message_id,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    } else {
      await bot.editMessageText(`❌ <b>Erro ao alterar nome</b>\n\n${result.error}`, {
        chat_id: chatId,
        message_id: statusMsg.message_id,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔄 Tentar novamente', callback_data: `edit_name_${clientId}` }],
            [{ text: '🏠 Menu', callback_data: 'action_menu' }]
          ]
        }
      });
    }
  }
  
  // ========================================
  // RESPOSTA RÁPIDA - DIGITAR NÚMERO
  // Quando o usuário está vendo um cliente ou revendedor
  // e digita um número, executa a ação correspondente
  // ========================================
  else if (msg.reply_to_message && /^\d+$/.test(msg.text.trim())) {
    const number = parseInt(msg.text.trim());
    const replyText = msg.reply_to_message.text || '';
    
    // Detectar se é cliente (tem "Validade" e "Telas")
    const isClient = replyText.includes('Validade:') && replyText.includes('Telas:');
    // Detectar se é revendedor (tem "Créditos:" e "Master:")
    const isReseller = replyText.includes('Créditos:') && replyText.includes('Master:');
    
    if (isClient) {
      // Extrair ID do cliente
      const idMatch = replyText.match(/ID:\s*`?(\d+)`?/);
      if (idMatch) {
        const clientId = idMatch[1];
        
        if (number < 1 || number > 12) {
          await bot.sendMessage(chatId, '⚠️ Digite um valor entre 1 e 12 meses.');
          return;
        }
        
        const statusMsg = await bot.sendMessage(chatId, `⏳ Renovando cliente ${clientId} por ${number} mês(es)...`);
        
        log(`[QUICK] Renovando cliente ${clientId} por ${number} meses`);
        
        const result = await api.renewClient(clientId, number);
        
        if (result.success) {
          log(`[QUICK] Renovado: ${clientId} +${number} meses`);
          await bot.editMessageText(`✅ *Renovado com sucesso!*\n\n🆔 Cliente: ${clientId}\n📅 +${number} mês(es)`, {
            chat_id: chatId,
            message_id: statusMsg.message_id,
            parse_mode: 'Markdown'
          });
        } else {
          await bot.editMessageText(`❌ *Erro na renovação*\n\n${result.error}`, {
            chat_id: chatId,
            message_id: statusMsg.message_id,
            parse_mode: 'Markdown'
          });
        }
      }
    } else if (isReseller) {
      // Extrair ID do revendedor
      const idMatch = replyText.match(/ID:\s*`?(\d+)`?/);
      if (idMatch) {
        const resellerId = idMatch[1];
        
        if (number < 1 || number > 10000) {
          await bot.sendMessage(chatId, '⚠️ Digite um valor entre 1 e 10.000 créditos.');
          return;
        }
        
        const statusMsg = await bot.sendMessage(chatId, `⏳ Adicionando ${number} créditos ao revendedor ${resellerId}...`);
        
        log(`[QUICK] Adicionando ${number} créditos ao revendedor ${resellerId}`);
        
        const result = await api.addCredits(resellerId, number);
        
        if (result.success) {
          // Extrair dados para salvar
          const usernameMatch = replyText.match(/🏪 \*?([^\*\n]+)\*?/);
          const resellerData = {
            id: resellerId,
            username: usernameMatch ? usernameMatch[1].trim() : `Revendedor_${resellerId}`
          };
          db.saveReseller(resellerData, number);
          
          log(`[QUICK] Créditos adicionados: ${resellerId} +${number}`);
          await bot.editMessageText(`✅ *Créditos adicionados!*\n\n🆔 Revendedor: ${resellerId}\n💰 +${number} créditos`, {
            chat_id: chatId,
            message_id: statusMsg.message_id,
            parse_mode: 'Markdown'
          });
        } else {
          await bot.editMessageText(`❌ *Erro na recarga*\n\n${result.error}`, {
            chat_id: chatId,
            message_id: statusMsg.message_id,
            parse_mode: 'Markdown'
          });
        }
      }
    }
  }
});

// ========================================
// SESSION KEEPER (BACKGROUND)
// ========================================
async function sessionKeeper() {
  const interval = CONFIG.sessionCheckInterval;
  log(`Session keeper iniciado (intervalo: ${interval / 1000}s)`);
  
  // Login inicial
  try {
    await session.login();
    log('Login inicial OK');
  } catch (error) {
    log(`Erro no login inicial: ${error.message}`, 'ERROR');
  }
  
  // Loop de verificação
  setInterval(async () => {
    try {
      const isActive = await session.checkSession();
      const info = session.getSessionInfo();
      
      if (isActive) {
        log(`Sessão ativa (${formatDuration(info.duration)})`);
      } else {
        log('Sessão expirou, re-logando...', 'WARNING');
        await session.login();
      }
    } catch (error) {
      log(`Erro no session keeper: ${error.message}`, 'ERROR');
    }
  }, interval);
}

// ========================================
// INICIAR
// ========================================
log('==========================================');
log('   KOFFICE TELEGRAM BOT');
log('==========================================');
log(`Domínio: ${CONFIG.koffice.domain}`);
log(`Admin ID: ${CONFIG.telegram.adminId}`);
log(`Check interval: ${CONFIG.sessionCheckInterval / 1000}s`);
log('==========================================');

sessionKeeper();

log('Bot rodando! Aguardando comandos...');