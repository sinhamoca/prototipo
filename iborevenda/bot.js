const TelegramBot = require('node-telegram-bot-api');
const { GerenciaAppClient } = require('./gerencia-client');

class GerenciaBot {
    constructor(token, adminId, email, password) {
        this.bot = new TelegramBot(token, { 
            polling: {
                params: {
                    allowed_updates: ['message', 'callback_query', 'inline_query', 'chosen_inline_result']
                }
            }
        });
        this.adminId = parseInt(adminId);
        this.client = new GerenciaAppClient({ email, password });
        this.userStates = {};
        this.userCache = {}; // Cache de usuários para acesso rápido
        
        this.setupHandlers();
    }

    // ==================== AUTENTICAÇÃO ====================
    
    isAdmin(chatId) {
        return parseInt(chatId) === this.adminId;
    }

    async ensureLoggedIn(chatId) {
        if (!this.client.isLoggedIn) {
            await this.bot.sendMessage(chatId, '🔄 Conectando ao painel...');
            const result = await this.client.login();
            if (!result.success) {
                await this.bot.sendMessage(chatId, '❌ Falha ao conectar no painel. Verifique as credenciais.');
                return false;
            }
        }
        return true;
    }

    // Login silencioso para inline queries
    async ensureLoggedInSilent() {
        if (!this.client.isLoggedIn) {
            const result = await this.client.login();
            return result.success;
        }
        return true;
    }

    // ==================== UTILIDADES ====================

    escapeMarkdown(text) {
        if (!text) return '';
        return String(text).replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');
    }

    // Trunca texto para exibição
    truncateText(text, maxLength = 40) {
        if (!text) return 'N/A';
        if (text.length <= maxLength) return text;
        return text.substring(0, maxLength) + '...';
    }

    // Extrai username da URL M3U8
    extractUsername(url) {
        if (!url) return null;
        const match = url.match(/username=([^&]+)/);
        return match ? match[1] : null;
    }

    // Extrai password da URL M3U8
    extractPassword(url) {
        if (!url) return null;
        const match = url.match(/password=([^&]+)/);
        return match ? match[1] : null;
    }

    formatUser(user) {
        // Verifica status baseado na data de expiração
        const expDate = user.expire_date ? new Date(user.expire_date) : null;
        const isActive = expDate ? expDate > new Date() : false;
        const status = isActive ? '🟢 Ativo' : '🔴 Inativo';
        
        const name = user.server_name || user.name || 'Sem nome';
        const mac = user.mac_device || user.mac || 'N/A';
        const m3u8 = user.m3u8_list || '';
        const dns = this.extractDnsFromUrl(m3u8) || 'N/A';
        const username = this.extractUsername(m3u8) || 'N/A';
        const password = this.extractPassword(m3u8) || 'N/A';
        
        return `${status}\n\n` +
               `👤 *Nome:*\n\`${this.escapeMarkdown(name)}\`\n\n` +
               `🆔 *ID:* \`${user.id}\`\n\n` +
               `📺 *MAC:*\n\`${this.escapeMarkdown(mac)}\`\n\n` +
               `🌐 *DNS:*\n\`${this.escapeMarkdown(dns)}\`\n\n` +
               `👤 *Usuário:* \`${this.escapeMarkdown(username)}\`\n\n` +
               `🔑 *Senha:* \`${this.escapeMarkdown(password)}\`\n\n` +
               `🔗 *Playlist M3U8:*\n\`${this.escapeMarkdown(m3u8 || 'Não configurado')}\``;
    }

    clearState(chatId) {
        delete this.userStates[chatId];
    }

    // Helper para enviar ou editar mensagem
    async sendOrEdit(chatId, messageId, text, options = {}, isInline = false) {
        if (isInline || !messageId) {
            return this.bot.sendMessage(chatId, text, options);
        } else {
            return this.bot.editMessageText(text, {
                chat_id: chatId,
                message_id: messageId,
                ...options
            });
        }
    }

    // ==================== MENUS ====================

    getMainMenuKeyboard() {
        return {
            inline_keyboard: [
                [
                    { text: '📊 Dashboard', callback_data: 'menu_dashboard' },
                    { text: '🔍 Buscar Usuário', callback_data: 'menu_search' }
                ],
                [
                    { text: '➕ Criar Usuário', callback_data: 'menu_create' },
                    { text: '📋 Listar Recentes', callback_data: 'menu_recent' }
                ],
                [
                    { text: '🔄 Reconectar Painel', callback_data: 'menu_reconnect' }
                ]
            ]
        };
    }

    getUserActionsKeyboard(oderId) {
        return {
            inline_keyboard: [
                [
                    { text: '📺 Editar MAC', callback_data: `edit_mac_${oderId}` },
                    { text: '👤 Editar Nome', callback_data: `edit_name_${oderId}` }
                ],
                [
                    { text: '🔗 Editar Playlist', callback_data: `edit_m3u8_${oderId}` },
                    { text: '🌐 Trocar DNS', callback_data: `edit_dns_${oderId}` }
                ],
                [
                    { text: '🗑️ Deletar', callback_data: `action_delete_${oderId}` },
                    { text: '➕ Adicionar Dias', callback_data: `action_adddays_${oderId}` }
                ],
                [
                    { text: '◀️ Menu Principal', callback_data: 'back_main' }
                ]
            ]
        };
    }

    getConfirmDeleteKeyboard(oderId) {
        return {
            inline_keyboard: [
                [
                    { text: '✅ Sim, deletar', callback_data: `confirm_delete_${oderId}` },
                    { text: '❌ Cancelar', callback_data: `view_user_${oderId}` }
                ]
            ]
        };
    }

    getCancelKeyboard() {
        return {
            inline_keyboard: [
                [{ text: '❌ Cancelar', callback_data: 'cancel' }]
            ]
        };
    }

    getConfirmCreateKeyboard() {
        return {
            inline_keyboard: [
                [
                    { text: '✅ Confirmar', callback_data: 'confirm_create' },
                    { text: '❌ Cancelar', callback_data: 'cancel' }
                ]
            ]
        };
    }

    // ==================== HANDLERS ====================

    setupHandlers() {
        // Debug: log de todos os eventos de polling
        this.bot.on('polling_error', (error) => {
            console.error('❌ Polling error:', error.message);
        });

        // Debug: captura todas as atualizações
        this.bot.on('message', (msg) => {
            console.log('📨 Message recebida:', msg.text?.substring(0, 50));
        });

        // Comando /start
        this.bot.onText(/\/start/, async (msg) => {
            const chatId = msg.chat.id;
            
            if (!this.isAdmin(chatId)) {
                return this.bot.sendMessage(chatId, '⛔ Acesso não autorizado.');
            }

            this.clearState(chatId);
            
            await this.bot.sendMessage(
                chatId,
                '🤖 *GerenciaApp Bot*\n\nSelecione uma opção:',
                { parse_mode: 'MarkdownV2', reply_markup: this.getMainMenuKeyboard() }
            );
        });

        // Comando /menu
        this.bot.onText(/\/menu/, async (msg) => {
            const chatId = msg.chat.id;
            
            if (!this.isAdmin(chatId)) return;

            this.clearState(chatId);
            
            await this.bot.sendMessage(
                chatId,
                '🤖 *Menu Principal*\n\nSelecione uma opção:',
                { parse_mode: 'MarkdownV2', reply_markup: this.getMainMenuKeyboard() }
            );
        });

        // Handler de callbacks (botões)
        this.bot.on('callback_query', async (query) => {
            const data = query.data;
            
            // Para mensagens inline, query.message pode não existir
            const isInlineMessage = !query.message;
            const chatId = query.message?.chat?.id || query.from.id;
            const messageId = query.message?.message_id;

            console.log('🔘 Callback recebido:', data, '- isInline:', isInlineMessage, '- chatId:', chatId);

            if (!this.isAdmin(chatId) && !this.isAdmin(query.from.id)) {
                return this.bot.answerCallbackQuery(query.id, { text: '⛔ Acesso não autorizado' });
            }

            try {
                await this.handleCallback(chatId, messageId, data, query, isInlineMessage);
            } catch (error) {
                console.error('Callback error:', error);
                await this.bot.answerCallbackQuery(query.id, { text: '❌ Erro ao processar' });
            }
        });

        // Handler de mensagens de texto (para inputs)
        this.bot.on('message', async (msg) => {
            if (msg.text && msg.text.startsWith('/')) return; // Ignora comandos
            
            const chatId = msg.chat.id;
            
            if (!this.isAdmin(chatId)) return;
            
            const state = this.userStates[chatId];
            console.log('📨 Mensagem recebida de', chatId, '- State:', state ? state.action : 'nenhum');
            
            if (state) {
                console.log('🔄 Processando state:', state.action, 'para:', state.oderId || state.step);
                await this.handleStateInput(chatId, msg.text, state);
            }
        });

        // Handler de Inline Query (pesquisa em tempo real)
        this.bot.on('inline_query', async (query) => {
            console.log('📥 Inline query recebida:', query.query, 'de:', query.from.id);
            
            const userId = query.from.id;
            const searchTerm = query.query.trim();

            // Verifica se é admin
            if (parseInt(userId) !== this.adminId) {
                console.log('❌ Usuário não autorizado:', userId, 'Admin:', this.adminId);
                return this.bot.answerInlineQuery(query.id, [], {
                    switch_pm_text: '⛔ Acesso não autorizado',
                    switch_pm_parameter: 'unauthorized',
                    cache_time: 0
                });
            }

            // Se não digitou nada, mostra instrução
            if (!searchTerm) {
                return this.bot.answerInlineQuery(query.id, [], {
                    switch_pm_text: '🔍 Digite o nome ou MAC para buscar...',
                    switch_pm_parameter: 'help',
                    cache_time: 0
                });
            }

            try {
                // Garante login
                console.log('🔐 Verificando login...');
                if (!await this.ensureLoggedInSilent()) {
                    console.log('❌ Falha no login');
                    return this.bot.answerInlineQuery(query.id, [], {
                        switch_pm_text: '❌ Erro de conexão com o painel',
                        switch_pm_parameter: 'error',
                        cache_time: 0
                    });
                }
                console.log('✅ Login OK');

                // Busca usuários
                console.log('🔍 Buscando:', searchTerm);
                const result = await this.client.searchUsers(searchTerm);
                console.log('📦 Resultado bruto:', JSON.stringify(result).substring(0, 200));
                
                let users = [];
                if (result?.props?.users) {
                    users = result.props.users.data || result.props.users;
                    if (!Array.isArray(users)) users = [];
                }
                console.log('👥 Usuários encontrados:', users.length);

                // Se não encontrou nada
                if (users.length === 0) {
                    return this.bot.answerInlineQuery(query.id, [], {
                        switch_pm_text: `❌ Nenhum resultado para "${searchTerm}"`,
                        switch_pm_parameter: 'notfound',
                        cache_time: 5
                    });
                }

                // Cache dos usuários encontrados
                users.forEach(u => this.userCache[u.id] = u);

                // Monta resultados inline (máximo 50)
                const results = users.slice(0, 50).map(user => {
                    const expDate = user.expire_date ? new Date(user.expire_date) : null;
                    const isActive = expDate ? expDate > new Date() : false;
                    const status = isActive ? '🟢' : '🔴';
                    const statusText = isActive ? '🟢 Ativo' : '🔴 Inativo';
                    
                    const userName = user.server_name || user.name || 'Sem nome';
                    const mac = user.mac_device || 'N/A';
                    const m3u8Full = user.m3u8_list || '';
                    const m3u8Preview = this.truncateText(m3u8Full, 50);
                    const dns = this.extractDnsFromUrl(m3u8Full) || 'N/A';
                    const username = this.extractUsername(m3u8Full) || 'N/A';
                    const password = this.extractPassword(m3u8Full) || 'N/A';

                    // Descrição que aparece no popup (prévia)
                    const description = `📺 ${mac} | 👤 ${username}\n🔗 ${m3u8Preview}`;

                    // Mensagem que será enviada ao clicar (detalhes completos com código copiável)
                    const messageText = 
                        `${statusText}\n\n` +
                        `👤 *Nome:*\n\`${userName}\`\n\n` +
                        `🆔 *ID:* \`${user.id}\`\n\n` +
                        `📺 *MAC:*\n\`${mac}\`\n\n` +
                        `🌐 *DNS:*\n\`${dns}\`\n\n` +
                        `👤 *Usuário:* \`${username}\`\n\n` +
                        `🔑 *Senha:* \`${password}\`\n\n` +
                        `🔗 *Playlist M3U8:*\n\`${m3u8Full || 'Não configurado'}\``;

                    return {
                        type: 'article',
                        id: String(user.id),
                        title: `${status} ${userName}`,
                        description: description,
                        thumb_url: 'https://cdn-icons-png.flaticon.com/512/3171/3171927.png',
                        input_message_content: {
                            message_text: messageText,
                            parse_mode: 'Markdown'
                        },
                        reply_markup: {
                            inline_keyboard: [
                                [
                                    { text: '📺 Editar MAC', callback_data: `edit_mac_${user.id}` },
                                    { text: '👤 Editar Nome', callback_data: `edit_name_${user.id}` }
                                ],
                                [
                                    { text: '🔗 Editar Playlist', callback_data: `edit_m3u8_${user.id}` },
                                    { text: '🌐 Trocar DNS', callback_data: `edit_dns_${user.id}` }
                                ],
                                [
                                    { text: '🗑️ Deletar', callback_data: `action_delete_${user.id}` },
                                    { text: '➕ Adicionar Dias', callback_data: `action_adddays_${user.id}` }
                                ],
                                [
                                    { text: '◀️ Menu Principal', callback_data: 'back_main' }
                                ]
                            ]
                        }
                    };
                });

                console.log('📤 Enviando', results.length, 'resultados');
                await this.bot.answerInlineQuery(query.id, results, {
                    cache_time: 10,
                    is_personal: true
                });
                console.log('✅ Resposta enviada');

            } catch (error) {
                console.error('❌ Inline query error:', error);
                await this.bot.answerInlineQuery(query.id, [], {
                    switch_pm_text: '❌ Erro ao buscar',
                    switch_pm_parameter: 'error',
                    cache_time: 0
                });
            }
        });

        // Handler para chosen_inline_result (quando usuário seleciona um resultado)
        this.bot.on('chosen_inline_result', async (result) => {
            // Garante que o usuário está no cache para ações subsequentes
            const userId = result.result_id;
            if (!this.userCache[userId]) {
                try {
                    const user = await this.client.findUser(userId);
                    if (user) {
                        this.userCache[user.id] = user;
                    }
                } catch (error) {
                    console.error('Error caching chosen user:', error);
                }
            }
        });
    }

    async handleCallback(chatId, messageId, data, query, isInlineMessage = false) {
        // Responde o callback imediatamente
        await this.bot.answerCallbackQuery(query.id);

        // Helper para enviar/editar mensagem
        const sendOrEdit = async (text, options = {}) => {
            if (isInlineMessage) {
                // Inline: envia nova mensagem no chat privado
                return this.bot.sendMessage(chatId, text, options);
            } else {
                // Normal: edita a mensagem existente
                return this.bot.editMessageText(text, {
                    chat_id: chatId,
                    message_id: messageId,
                    ...options
                });
            }
        };

        // Menu principal
        if (data === 'back_main' || data === 'cancel') {
            this.clearState(chatId);
            return sendOrEdit(
                '🤖 *Menu Principal*\n\nSelecione uma opção:',
                {
                    parse_mode: 'MarkdownV2',
                    reply_markup: this.getMainMenuKeyboard()
                }
            );
        }

        // Dashboard
        if (data === 'menu_dashboard') {
            return this.showDashboard(chatId, messageId, isInlineMessage);
        }

        // Buscar
        if (data === 'menu_search') {
            return this.startSearch(chatId, messageId, isInlineMessage);
        }

        // Criar
        if (data === 'menu_create') {
            return this.startCreate(chatId, messageId, isInlineMessage);
        }

        // Listar recentes
        if (data === 'menu_recent') {
            return this.showRecentUsers(chatId, messageId, isInlineMessage);
        }

        // Reconectar
        if (data === 'menu_reconnect') {
            return this.reconnect(chatId, messageId, isInlineMessage);
        }

        // Ver usuário
        if (data.startsWith('view_user_')) {
            const oderId = data.replace('view_user_', '');
            return this.showUser(chatId, messageId, oderId, isInlineMessage);
        }

        // Selecionar usuário da lista
        if (data.startsWith('select_user_')) {
            const oderId = data.replace('select_user_', '');
            return this.showUser(chatId, messageId, oderId, isInlineMessage);
        }

        // Ações do usuário
        if (data.startsWith('action_delete_')) {
            const oderId = data.replace('action_delete_', '');
            return this.confirmDelete(chatId, messageId, oderId, isInlineMessage);
        }

        if (data.startsWith('action_adddays_')) {
            const oderId = data.replace('action_adddays_', '');
            return this.startAddDays(chatId, messageId, oderId, isInlineMessage);
        }

        if (data.startsWith('action_renew')) {
            const match = data.match(/action_renew(\d+)_(.+)/);
            if (match) {
                const days = parseInt(match[1]);
                const oderId = match[2];
                return this.renewUser(chatId, messageId, oderId, days, isInlineMessage);
            }
        }

        // Confirmar delete
        if (data.startsWith('confirm_delete_')) {
            const oderId = data.replace('confirm_delete_', '');
            return this.deleteUser(chatId, messageId, oderId, isInlineMessage);
        }

        // Editar campos
        if (data.startsWith('edit_name_')) {
            const oderId = data.replace('edit_name_', '');
            return this.startEditField(chatId, messageId, oderId, 'name', isInlineMessage);
        }

        if (data.startsWith('edit_mac_')) {
            const oderId = data.replace('edit_mac_', '');
            return this.startEditField(chatId, messageId, oderId, 'mac', isInlineMessage);
        }

        if (data.startsWith('edit_m3u8_')) {
            const oderId = data.replace('edit_m3u8_', '');
            return this.startEditField(chatId, messageId, oderId, 'm3u8', isInlineMessage);
        }

        if (data.startsWith('edit_dns_')) {
            const oderId = data.replace('edit_dns_', '');
            return this.startEditDns(chatId, messageId, oderId, isInlineMessage);
        }

        // Confirmar criação
        if (data === 'confirm_create') {
            return this.confirmCreate(chatId, messageId, isInlineMessage);
        }

        // Pular campo na criação
        if (data === 'skip_field') {
            return this.skipCreateField(chatId, messageId);
        }

        // Navegação de páginas
        if (data.startsWith('page_')) {
            const parts = data.split('_');
            const page = parseInt(parts[2]);
            const searchQuery = parts.slice(3).join('_');
            return this.showSearchResults(chatId, messageId, searchQuery, page);
        }
    }

    // ==================== DASHBOARD ====================

    async showDashboard(chatId, messageId) {
        if (!await this.ensureLoggedIn(chatId)) return;

        try {
            await this.bot.editMessageText(
                '📊 *Carregando dashboard\\.\\.\\.*',
                { chat_id: chatId, message_id: messageId, parse_mode: 'MarkdownV2' }
            );

            const result = await this.client.getDashboard();
            const props = result?.props || {};
            
            // Conta usuários e revendas dos dados disponíveis
            const userCount = props.users?.total || props.users?.data?.length || 0;
            const resalesCount = props.resales?.total || props.resales?.data?.length || 0;
            
            const text = `📊 *Dashboard*\n\n` +
                `👥 Usuários: *${userCount}*\n` +
                `🏪 Revendas: *${resalesCount}*`;

            await this.bot.editMessageText(text, {
                chat_id: chatId,
                message_id: messageId,
                parse_mode: 'MarkdownV2',
                reply_markup: {
                    inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                }
            });
        } catch (error) {
            console.error('Dashboard error:', error);
            await this.bot.editMessageText(
                '❌ Erro ao carregar dashboard',
                {
                    chat_id: chatId,
                    message_id: messageId,
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                    }
                }
            );
        }
    }

    // ==================== BUSCA ====================

    async startSearch(chatId, messageId) {
        this.userStates[chatId] = { action: 'search', messageId };

        await this.bot.editMessageText(
            '🔍 *Buscar Usuário*\n\nDigite o nome, MAC ou ID do usuário:',
            {
                chat_id: chatId,
                message_id: messageId,
                parse_mode: 'MarkdownV2',
                reply_markup: this.getCancelKeyboard()
            }
        );
    }

    async showSearchResults(chatId, messageId, searchQuery, page = 1) {
        if (!await this.ensureLoggedIn(chatId)) return;

        try {
            const result = await this.client.searchUsers(searchQuery);
            
            // Extrai array de usuários da resposta
            let users = [];
            if (result?.props?.users) {
                users = result.props.users.data || result.props.users;
                if (!Array.isArray(users)) users = [];
            }
            
            if (users.length === 0) {
                return this.bot.editMessageText(
                    `🔍 Nenhum usuário encontrado para: *${this.escapeMarkdown(searchQuery)}*`,
                    {
                        chat_id: chatId,
                        message_id: messageId,
                        parse_mode: 'MarkdownV2',
                        reply_markup: {
                            inline_keyboard: [
                                [{ text: '🔍 Nova Busca', callback_data: 'menu_search' }],
                                [{ text: '◀️ Menu Principal', callback_data: 'back_main' }]
                            ]
                        }
                    }
                );
            }

            // Cache dos usuários
            users.forEach(u => this.userCache[u.id] = u);

            // Paginação
            const perPage = 8;
            const totalPages = Math.ceil(users.length / perPage);
            const start = (page - 1) * perPage;
            const pageUsers = users.slice(start, start + perPage);

            // Botões de usuários
            const userButtons = pageUsers.map(user => {
                const expDate = user.expire_date ? new Date(user.expire_date) : null;
                const isActive = expDate ? expDate > new Date() : false;
                const status = isActive ? '🟢' : '🔴';
                const userName = user.server_name || user.name || 'Sem nome';
                return [{ 
                    text: `${status} ${userName}`, 
                    callback_data: `select_user_${user.id}` 
                }];
            });

            // Navegação
            const navButtons = [];
            if (page > 1) {
                navButtons.push({ text: '◀️ Anterior', callback_data: `page_search_${page - 1}_${searchQuery}` });
            }
            if (page < totalPages) {
                navButtons.push({ text: 'Próxima ▶️', callback_data: `page_search_${page + 1}_${searchQuery}` });
            }

            const keyboard = [
                ...userButtons,
                ...(navButtons.length > 0 ? [navButtons] : []),
                [{ text: '🔍 Nova Busca', callback_data: 'menu_search' }],
                [{ text: '◀️ Menu Principal', callback_data: 'back_main' }]
            ];

            await this.bot.editMessageText(
                `🔍 *Resultados para:* ${this.escapeMarkdown(searchQuery)}\n` +
                `📄 Página ${page}/${totalPages} \\(${users.length} encontrados\\)\n\n` +
                `Selecione um usuário:`,
                {
                    chat_id: chatId,
                    message_id: messageId,
                    parse_mode: 'MarkdownV2',
                    reply_markup: { inline_keyboard: keyboard }
                }
            );
        } catch (error) {
            console.error('Search error:', error);
            await this.bot.editMessageText(
                '❌ Erro ao buscar usuários',
                {
                    chat_id: chatId,
                    message_id: messageId,
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                    }
                }
            );
        }
    }

    // ==================== VER USUÁRIO ====================

    async showUser(chatId, messageId, oderId, isInline = false) {
        if (!await this.ensureLoggedIn(chatId)) return;

        try {
            // Tenta do cache primeiro, senão busca
            let user = this.userCache[oderId];
            if (!user) {
                user = await this.client.findUser(oderId);
            }

            if (!user) {
                return this.sendOrEdit(chatId, messageId,
                    '❌ Usuário não encontrado',
                    {
                        reply_markup: {
                            inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                        }
                    },
                    isInline
                );
            }

            this.userCache[user.id] = user;

            await this.sendOrEdit(chatId, messageId,
                `👤 *Detalhes do Usuário*\n\n${this.formatUser(user)}`,
                {
                    parse_mode: 'MarkdownV2',
                    reply_markup: this.getUserActionsKeyboard(user.id)
                },
                isInline
            );
        } catch (error) {
            console.error('Show user error:', error);
            await this.sendOrEdit(chatId, messageId,
                '❌ Erro ao carregar usuário',
                {
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                    }
                },
                isInline
            );
        }
    }

    // ==================== LISTAR RECENTES ====================

    async showRecentUsers(chatId, messageId) {
        if (!await this.ensureLoggedIn(chatId)) return;

        try {
            await this.bot.editMessageText(
                '📋 *Carregando usuários\\.\\.\\.*',
                { chat_id: chatId, message_id: messageId, parse_mode: 'MarkdownV2' }
            );

            const result = await this.client.getUsers();
            
            // Extrai array de usuários da resposta
            let users = [];
            if (result?.props?.users) {
                users = result.props.users.data || result.props.users;
                if (!Array.isArray(users)) users = [];
            }
            
            if (users.length === 0) {
                return this.bot.editMessageText(
                    '📋 Nenhum usuário cadastrado',
                    {
                        chat_id: chatId,
                        message_id: messageId,
                        reply_markup: {
                            inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                        }
                    }
                );
            }

            // Cache e pega os 10 mais recentes
            const recentUsers = users.slice(0, 10);
            recentUsers.forEach(u => this.userCache[u.id] = u);

            const userButtons = recentUsers.map(user => {
                const expDate = user.expire_date ? new Date(user.expire_date) : null;
                const isActive = expDate ? expDate > new Date() : false;
                const status = isActive ? '🟢' : '🔴';
                const userName = user.server_name || user.name || 'Sem nome';
                return [{ 
                    text: `${status} ${userName}`, 
                    callback_data: `select_user_${user.id}` 
                }];
            });

            await this.bot.editMessageText(
                `📋 *Usuários Recentes*\n\nTotal: ${users.length} usuários\nMostrando os 10 mais recentes:`,
                {
                    chat_id: chatId,
                    message_id: messageId,
                    parse_mode: 'MarkdownV2',
                    reply_markup: {
                        inline_keyboard: [
                            ...userButtons,
                            [{ text: '🔍 Buscar Específico', callback_data: 'menu_search' }],
                            [{ text: '◀️ Menu Principal', callback_data: 'back_main' }]
                        ]
                    }
                }
            );
        } catch (error) {
            console.error('Recent users error:', error);
            await this.bot.editMessageText(
                '❌ Erro ao listar usuários',
                {
                    chat_id: chatId,
                    message_id: messageId,
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                    }
                }
            );
        }
    }

    // ==================== EDITAR ====================

    async startEditField(chatId, messageId, oderId, field, isInline = false) {
        const user = this.userCache[oderId];
        const fieldNames = {
            name: 'Nome',
            mac: 'MAC',
            m3u8: 'URL M3U8/Playlist'
        };

        const currentValues = {
            name: user?.server_name || user?.name || 'N/A',
            mac: user?.mac_device || user?.mac || 'N/A',
            m3u8: user?.m3u8_list || 'N/A'
        };

        this.userStates[chatId] = {
            action: 'edit',
            oderId,
            field,
            messageId: isInline ? null : messageId
        };

        console.log('📝 State salvo para chatId:', chatId, '- action: edit, field:', field, '- oderId:', oderId);

        await this.sendOrEdit(chatId, messageId,
            `✏️ *Editar ${fieldNames[field]}*\n\n` +
            `👤 Usuário: ${this.escapeMarkdown(user?.server_name || user?.name || oderId)}\n` +
            `📝 Valor atual: \`${this.escapeMarkdown(currentValues[field])}\`\n\n` +
            `Digite o novo valor:`,
            {
                parse_mode: 'MarkdownV2',
                reply_markup: {
                    inline_keyboard: [[{ text: '❌ Cancelar', callback_data: `view_user_${oderId}` }]]
                }
            },
            isInline
        );
    }

    // Extrai o DNS (domínio base) de uma URL M3U8
    extractDnsFromUrl(url) {
        if (!url) return null;
        try {
            const match = url.match(/^(https?:\/\/[^\/]+)/);
            return match ? match[1] : null;
        } catch (e) {
            return null;
        }
    }

    // Substitui o DNS mantendo o restante da URL
    replaceDnsInUrl(url, newDns) {
        if (!url || !newDns) return url;
        try {
            // Remove barra final do novo DNS se tiver
            newDns = newDns.replace(/\/+$/, '');
            // Substitui o domínio base mantendo o resto
            return url.replace(/^https?:\/\/[^\/]+/, newDns);
        } catch (e) {
            return url;
        }
    }

    async startEditDns(chatId, messageId, oderId, isInline = false) {
        const user = this.userCache[oderId];
        const m3u8Url = user?.m3u8_list || '';
        const currentDns = this.extractDnsFromUrl(m3u8Url);

        if (!m3u8Url) {
            return this.sendOrEdit(chatId, messageId,
                `❌ *Erro*\n\nEste usuário não possui playlist M3U8 configurada\\.`,
                {
                    parse_mode: 'MarkdownV2',
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Voltar', callback_data: `view_user_${oderId}` }]]
                    }
                },
                isInline
            );
        }

        this.userStates[chatId] = {
            action: 'edit_dns',
            oderId,
            messageId: isInline ? null : messageId
        };

        await this.sendOrEdit(chatId, messageId,
            `🌐 *Trocar DNS da Playlist*\n\n` +
            `👤 Usuário: ${this.escapeMarkdown(user?.server_name || user?.name || oderId)}\n\n` +
            `📍 DNS atual: \`${this.escapeMarkdown(currentDns || 'N/A')}\`\n\n` +
            `Digite o novo DNS \\(ex: http://novoservidor\\.com\\):`,
            {
                parse_mode: 'MarkdownV2',
                reply_markup: {
                    inline_keyboard: [[{ text: '❌ Cancelar', callback_data: `view_user_${oderId}` }]]
                }
            },
            isInline
        );
    }

    // ==================== DELETAR ====================

    async confirmDelete(chatId, messageId, oderId, isInline = false) {
        const user = this.userCache[oderId];

        await this.sendOrEdit(chatId, messageId,
            `🗑️ *Confirmar Exclusão*\n\n` +
            `Tem certeza que deseja deletar o usuário?\n\n` +
            `👤 *${this.escapeMarkdown(user?.server_name || user?.name || oderId)}*\n\n` +
            `⚠️ Esta ação não pode ser desfeita\\!`,
            {
                parse_mode: 'MarkdownV2',
                reply_markup: this.getConfirmDeleteKeyboard(oderId)
            },
            isInline
        );
    }

    async deleteUser(chatId, messageId, oderId, isInline = false) {
        if (!await this.ensureLoggedIn(chatId)) return;

        try {
            await this.sendOrEdit(chatId, messageId,
                '🗑️ *Deletando usuário\\.\\.\\.*',
                { parse_mode: 'MarkdownV2' },
                isInline
            );

            // Usa deleteUserById com o ID direto
            const result = await this.client.deleteUserById(oderId);
            
            if (!result.success) {
                throw new Error(result.error || 'Falha ao deletar');
            }
            
            delete this.userCache[oderId];

            await this.bot.sendMessage(chatId,
                '✅ *Usuário deletado com sucesso\\!*',
                {
                    parse_mode: 'MarkdownV2',
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                    }
                }
            );
        } catch (error) {
            console.error('Delete error:', error);
            await this.bot.sendMessage(chatId,
                '❌ Erro ao deletar usuário',
                {
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                    }
                }
            );
        }
    }

    // ==================== ADICIONAR DIAS / RENOVAR ====================

    async startAddDays(chatId, messageId, oderId, isInline = false) {
        const user = this.userCache[oderId];

        this.userStates[chatId] = {
            action: 'adddays',
            oderId,
            messageId: isInline ? null : messageId
        };

        await this.sendOrEdit(chatId, messageId,
            `➕ *Adicionar Dias*\n\n` +
            `👤 Usuário: ${this.escapeMarkdown(user?.server_name || user?.name || oderId)}\n\n` +
            `Escolha uma opção ou digite a quantidade:`,
            {
                parse_mode: 'MarkdownV2',
                reply_markup: {
                    inline_keyboard: [
                        [
                            { text: '7 dias', callback_data: `action_renew7_${oderId}` },
                            { text: '15 dias', callback_data: `action_renew15_${oderId}` },
                            { text: '30 dias', callback_data: `action_renew30_${oderId}` }
                        ],
                        [
                            { text: '60 dias', callback_data: `action_renew60_${oderId}` },
                            { text: '90 dias', callback_data: `action_renew90_${oderId}` },
                            { text: '365 dias', callback_data: `action_renew365_${oderId}` }
                        ],
                        [{ text: '❌ Cancelar', callback_data: `view_user_${oderId}` }]
                    ]
                }
            },
            isInline
        );
    }

    async renewUser(chatId, messageId, oderId, days, isInline = false) {
        if (!await this.ensureLoggedIn(chatId)) return;

        try {
            await this.sendOrEdit(chatId, messageId,
                `🔄 *Renovando por ${days} dias\\.\\.\\.*`,
                { parse_mode: 'MarkdownV2' },
                isInline
            );

            // Pega usuário do cache
            const user = this.userCache[oderId];
            if (!user) {
                throw new Error('Usuário não encontrado no cache. Tente buscar novamente.');
            }
            
            // Calcula nova data de expiração
            const currentExp = user.expire_date 
                ? new Date(user.expire_date) 
                : new Date();
            currentExp.setDate(currentExp.getDate() + days);
            const newExpireDate = currentExp.toISOString().split('T')[0];

            // Monta payload completo
            const payload = {
                modo_selecao: user.modo_selecao || 1,
                mac_device: user.mac_device,
                server_name: user.server_name,
                account_username: user.email || '',
                account_password: '',
                xteam_username: user.xteam_username || null,
                xteam_password: user.xteam_password || null,
                dns: user.dns || null,
                m3u8_list: user.m3u8_list,
                url_epg: user.url_epg || null,
                price: user.price || null,
                ranking_app_id: undefined,
                plan_id: user.plan_id || null,
                expire_date: newExpireDate
            };

            // Chama updateUser direto
            const result = await this.client.updateUser(user.id, payload);
            
            if (!result.success) {
                throw new Error(result.error || 'Falha ao renovar');
            }
            
            // Atualiza cache
            this.userCache[oderId].expire_date = newExpireDate;

            this.clearState(chatId);

            await this.bot.sendMessage(chatId,
                `✅ *Renovado com sucesso\\!*\n\n➕ ${days} dias adicionados`,
                {
                    parse_mode: 'MarkdownV2',
                    reply_markup: {
                        inline_keyboard: [
                            [{ text: '👤 Ver Usuário', callback_data: `view_user_${oderId}` }],
                            [{ text: '◀️ Menu Principal', callback_data: 'back_main' }]
                        ]
                    }
                }
            );
        } catch (error) {
            console.error('Renew error:', error);
            await this.bot.sendMessage(chatId,
                '❌ Erro ao renovar usuário',
                {
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Voltar', callback_data: `view_user_${oderId}` }]]
                    }
                }
            );
        }
    }

    // ==================== CRIAR USUÁRIO ====================

    async startCreate(chatId, messageId) {
        this.userStates[chatId] = {
            action: 'create',
            step: 'name',
            data: {},
            messageId
        };

        await this.bot.editMessageText(
            `➕ *Criar Novo Usuário*\n\n` +
            `*Passo 1/3:* Digite o nome do usuário:`,
            {
                chat_id: chatId,
                message_id: messageId,
                parse_mode: 'MarkdownV2',
                reply_markup: this.getCancelKeyboard()
            }
        );
    }

    async skipCreateField(chatId, messageId) {
        const state = this.userStates[chatId];
        if (!state || state.action !== 'create') return;

        // Avança para o próximo passo
        if (state.step === 'mac') {
            state.step = 'm3u8';
            return this.promptCreateStep(chatId, messageId, state);
        } else if (state.step === 'm3u8') {
            state.data.days = 365; // Padrão 365 dias
            return this.showCreateConfirmation(chatId, messageId, state);
        }
    }

    async promptCreateStep(chatId, messageId, state) {
        const steps = {
            mac: {
                title: 'Passo 2/3',
                prompt: 'Digite o MAC Address:',
                example: 'Formato: AA:BB:CC:DD:EE:FF'
            },
            m3u8: {
                title: 'Passo 3/3',
                prompt: 'Digite a URL da playlist M3U8:',
                example: 'Formato: http://servidor.com/lista.m3u8'
            }
        };

        const stepInfo = steps[state.step];

        await this.bot.editMessageText(
            `➕ *Criar Novo Usuário*\n\n` +
            `*${stepInfo.title}:* ${stepInfo.prompt}\n` +
            `_${this.escapeMarkdown(stepInfo.example)}_`,
            {
                chat_id: chatId,
                message_id: messageId,
                parse_mode: 'MarkdownV2',
                reply_markup: {
                    inline_keyboard: [
                        [{ text: '⏭️ Pular', callback_data: 'skip_field' }],
                        [{ text: '❌ Cancelar', callback_data: 'cancel' }]
                    ]
                }
            }
        );
    }

    async showCreateConfirmation(chatId, messageId, state) {
        const data = state.data;
        
        await this.bot.editMessageText(
            `➕ *Confirmar Criação*\n\n` +
            `👤 Nome: *${this.escapeMarkdown(data.name)}*\n` +
            `📺 MAC: \`${this.escapeMarkdown(data.mac || 'Não definido')}\`\n` +
            `🔗 M3U8: ${data.playlistUrl ? 'Configurado' : 'Não definido'}\n` +
            `📅 Validade: *365 dias*\n\n` +
            `Confirma a criação?`,
            {
                chat_id: chatId,
                message_id: messageId,
                parse_mode: 'MarkdownV2',
                reply_markup: this.getConfirmCreateKeyboard()
            }
        );
    }

    async confirmCreate(chatId, messageId) {
        const state = this.userStates[chatId];
        if (!state || state.action !== 'create') return;

        if (!await this.ensureLoggedIn(chatId)) return;

        try {
            await this.bot.editMessageText(
                '➕ *Criando usuário\\.\\.\\.*',
                { chat_id: chatId, message_id: messageId, parse_mode: 'MarkdownV2' }
            );

            // Calcula data de expiração - sempre 365 dias
            const expireDate = new Date();
            expireDate.setDate(expireDate.getDate() + 365);

            // Mapeia para campos da API
            const createData = {
                server_name: state.data.name,
                mac_device: state.data.mac || '00:00:00:00:00:00',
                m3u8_list: state.data.playlistUrl || '',
                expire_date: expireDate.toISOString().split('T')[0]
            };

            const result = await this.client.createUser(createData);
            this.clearState(chatId);

            if (!result.success) {
                throw new Error(result.error || 'Falha ao criar');
            }

            if (result.user) {
                this.userCache[result.user.id] = result.user;
            }

            await this.bot.editMessageText(
                `✅ *Usuário criado com sucesso\\!*\n\n` +
                `👤 Nome: *${this.escapeMarkdown(state.data.name)}*`,
                {
                    chat_id: chatId,
                    message_id: messageId,
                    parse_mode: 'MarkdownV2',
                    reply_markup: {
                        inline_keyboard: [
                            [{ text: '➕ Criar Outro', callback_data: 'menu_create' }],
                            [{ text: '◀️ Menu Principal', callback_data: 'back_main' }]
                        ]
                    }
                }
            );
        } catch (error) {
            console.error('Create error:', error);
            await this.bot.editMessageText(
                '❌ Erro ao criar usuário',
                {
                    chat_id: chatId,
                    message_id: messageId,
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                    }
                }
            );
        }
    }

    // ==================== RECONECTAR ====================

    async reconnect(chatId, messageId) {
        try {
            await this.bot.editMessageText(
                '🔄 *Reconectando ao painel\\.\\.\\.*',
                { chat_id: chatId, message_id: messageId, parse_mode: 'MarkdownV2' }
            );

            // Força novo login
            this.client.isLoggedIn = false;
            const result = await this.client.login();

            if (result.success) {
                await this.bot.editMessageText(
                    '✅ *Reconectado com sucesso\\!*',
                    {
                        chat_id: chatId,
                        message_id: messageId,
                        parse_mode: 'MarkdownV2',
                        reply_markup: {
                            inline_keyboard: [[{ text: '◀️ Menu Principal', callback_data: 'back_main' }]]
                        }
                    }
                );
            } else {
                await this.bot.editMessageText(
                    '❌ Falha ao reconectar\\. Verifique as credenciais\\.',
                    {
                        chat_id: chatId,
                        message_id: messageId,
                        parse_mode: 'MarkdownV2',
                        reply_markup: {
                            inline_keyboard: [[{ text: '🔄 Tentar Novamente', callback_data: 'menu_reconnect' }]]
                        }
                    }
                );
            }
        } catch (error) {
            console.error('Reconnect error:', error);
        }
    }

    // ==================== HANDLER DE INPUTS ====================

    async handleStateInput(chatId, text, state) {
        // Busca
        if (state.action === 'search') {
            this.clearState(chatId);
            return this.showSearchResults(chatId, state.messageId, text);
        }

        // Edição
        if (state.action === 'edit') {
            return this.processEdit(chatId, state.messageId, text, state);
        }

        // Edição de DNS
        if (state.action === 'edit_dns') {
            return this.processEditDns(chatId, state.messageId, text, state);
        }

        // Adicionar dias
        if (state.action === 'adddays') {
            const days = parseInt(text);
            if (isNaN(days) || days <= 0) {
                await this.bot.sendMessage(chatId, '❌ Digite um número válido de dias');
                return;
            }
            this.clearState(chatId);
            return this.renewUser(chatId, state.messageId, state.oderId, days);
        }

        // Criação - multi-step
        if (state.action === 'create') {
            return this.processCreateStep(chatId, state.messageId, text, state);
        }
    }

    async processEditDns(chatId, messageId, newDns, state) {
        if (!await this.ensureLoggedIn(chatId)) return;

        const { oderId } = state;

        try {
            // Valida o novo DNS
            if (!newDns.match(/^https?:\/\/.+/)) {
                await this.bot.sendMessage(chatId, '❌ DNS inválido. Use o formato: http://servidor.com ou https://servidor.com');
                return;
            }

            // Pega usuário do cache
            const user = this.userCache[oderId];
            if (!user) {
                throw new Error('Usuário não encontrado no cache. Tente buscar novamente.');
            }

            const oldUrl = user.m3u8_list;
            const newUrl = this.replaceDnsInUrl(oldUrl, newDns);

            if (oldUrl === newUrl) {
                await this.bot.sendMessage(chatId, '⚠️ O DNS já é o mesmo, nenhuma alteração feita.');
                this.clearState(chatId);
                return;
            }

            // Monta payload completo
            const payload = {
                modo_selecao: user.modo_selecao || 1,
                mac_device: user.mac_device,
                server_name: user.server_name,
                account_username: user.email || '',
                account_password: '',
                xteam_username: user.xteam_username || null,
                xteam_password: user.xteam_password || null,
                dns: user.dns || null,
                m3u8_list: newUrl,
                url_epg: user.url_epg || null,
                price: user.price || null,
                ranking_app_id: undefined,
                plan_id: user.plan_id || null,
                expire_date: user.expire_date || user.expire_account
            };

            await this.bot.sendMessage(chatId, '🔄 *Atualizando DNS\\.\\.\\.*', { parse_mode: 'MarkdownV2' });

            // Chama updateUser
            const result = await this.client.updateUser(user.id, payload);

            if (!result.success) {
                throw new Error(result.error || 'Falha ao atualizar');
            }

            // Atualiza cache
            this.userCache[oderId] = { ...user, m3u8_list: newUrl };

            this.clearState(chatId);

            const oldDns = this.extractDnsFromUrl(oldUrl);

            await this.bot.sendMessage(chatId,
                `✅ *DNS atualizado com sucesso\\!*\n\n` +
                `📍 DNS antigo: \`${this.escapeMarkdown(oldDns)}\`\n` +
                `📍 DNS novo: \`${this.escapeMarkdown(newDns)}\``,
                {
                    parse_mode: 'MarkdownV2',
                    reply_markup: {
                        inline_keyboard: [
                            [{ text: '👤 Ver Usuário', callback_data: `view_user_${oderId}` }],
                            [{ text: '◀️ Menu Principal', callback_data: 'back_main' }]
                        ]
                    }
                }
            );
        } catch (error) {
            console.error('Edit DNS error:', error);
            await this.bot.sendMessage(chatId,
                '❌ Erro ao atualizar DNS',
                {
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Voltar', callback_data: `view_user_${oderId}` }]]
                    }
                }
            );
            this.clearState(chatId);
        }
    }

    async processEdit(chatId, messageId, value, state) {
        if (!await this.ensureLoggedIn(chatId)) return;

        const { oderId, field } = state;
        const fieldNames = { name: 'Nome', mac: 'MAC', m3u8: 'Playlist' };

        try {
            // Pega usuário do cache
            const user = this.userCache[oderId];
            if (!user) {
                throw new Error('Usuário não encontrado no cache. Tente buscar novamente.');
            }
            
            // Monta payload completo igual editUser faz
            const payload = {
                modo_selecao: user.modo_selecao || 1,
                mac_device: user.mac_device,
                server_name: user.server_name,
                account_username: user.email || '',
                account_password: '',
                xteam_username: user.xteam_username || null,
                xteam_password: user.xteam_password || null,
                dns: user.dns || null,
                m3u8_list: user.m3u8_list,
                url_epg: user.url_epg || null,
                price: user.price || null,
                ranking_app_id: undefined,
                plan_id: user.plan_id || null,
                expire_date: user.expire_date || user.expire_account
            };
            
            // Atualiza o campo específico
            if (field === 'm3u8') {
                payload.m3u8_list = value;
            } else if (field === 'mac') {
                payload.mac_device = value;
            } else if (field === 'name') {
                payload.server_name = value;
            }

            // Envia mensagem de loading
            await this.bot.sendMessage(chatId,
                `✏️ *Atualizando ${fieldNames[field]}\\.\\.\\.*`,
                { parse_mode: 'MarkdownV2' }
            );

            // Chama updateUser direto com o ID e payload completo
            const result = await this.client.updateUser(user.id, payload);

            if (!result.success) {
                throw new Error(result.error || 'Falha ao atualizar');
            }

            // Atualiza cache
            this.userCache[oderId] = { ...user, ...payload };

            this.clearState(chatId);

            await this.bot.sendMessage(chatId,
                `✅ *${fieldNames[field]} atualizado com sucesso\\!*`,
                {
                    parse_mode: 'MarkdownV2',
                    reply_markup: {
                        inline_keyboard: [
                            [{ text: '👤 Ver Usuário', callback_data: `view_user_${oderId}` }],
                            [{ text: '◀️ Menu Principal', callback_data: 'back_main' }]
                        ]
                    }
                }
            );
        } catch (error) {
            console.error('Edit error:', error);
            await this.bot.sendMessage(chatId,
                '❌ Erro ao atualizar',
                {
                    reply_markup: {
                        inline_keyboard: [[{ text: '◀️ Voltar', callback_data: `view_user_${oderId}` }]]
                    }
                }
            );
            this.clearState(chatId);
        }
    }

    async processCreateStep(chatId, messageId, value, state) {
        if (state.step === 'name') {
            if (!value || value.trim().length < 2) {
                await this.bot.sendMessage(chatId, '❌ Nome deve ter pelo menos 2 caracteres');
                return;
            }
            state.data.name = value.trim();
            state.step = 'mac';
            return this.promptCreateStep(chatId, messageId, state);
        }

        if (state.step === 'mac') {
            state.data.mac = value.trim();
            state.step = 'm3u8';
            return this.promptCreateStep(chatId, messageId, state);
        }

        if (state.step === 'm3u8') {
            state.data.playlistUrl = value.trim();
            return this.showCreateConfirmation(chatId, messageId, state);
        }
    }

    // ==================== AUTO RECONEXÃO ====================

    async checkAndReconnect() {
        const now = new Date().toLocaleString('pt-BR');
        console.log(`\n[${now}] ========== VERIFICAÇÃO DE CONEXÃO ==========`);

        try {
            // Primeiro, verifica se a sessão ainda é válida
            console.log(`[${now}] 🔍 Verificando sessão...`);
            const sessionValid = await this.client.checkSession();
            
            if (sessionValid) {
                console.log(`[${now}] ✅ Sessão válida - Conexão OK`);
                this.client.isLoggedIn = true;
                return;
            }

            // Sessão inválida - precisa reconectar
            console.log(`[${now}] ⚠️ Sessão inválida. Iniciando reconexão...`);
            this.client.isLoggedIn = false;

            // Tenta reconectar normalmente primeiro
            console.log(`[${now}] 🔄 Tentativa 1: Login normal...`);
            let result = await this.client.login();
            
            if (result.success) {
                console.log(`[${now}] ✅ Reconectado com sucesso!`);
                try {
                    await this.bot.sendMessage(this.adminId, '🔄 *Reconexão automática realizada com sucesso\\!*', { parse_mode: 'MarkdownV2' });
                } catch (e) {}
                return;
            }

            // Se falhou, força reset completo e tenta novamente
            console.log(`[${now}] ❌ Tentativa 1 falhou. Forçando reset completo...`);
            this.client.forceReset();
            
            // Aguarda um pouco antes de tentar novamente
            await this.sleep(3000);
            
            console.log(`[${now}] 🔄 Tentativa 2: Login após reset...`);
            result = await this.client.login();
            
            if (result.success) {
                console.log(`[${now}] ✅ Reconectado com sucesso após reset!`);
                try {
                    await this.bot.sendMessage(this.adminId, '🔄 *Reconexão automática realizada com sucesso \\(após reset\\)\\!*', { parse_mode: 'MarkdownV2' });
                } catch (e) {}
                return;
            }

            // Se ainda falhou, tenta mais uma vez com delay maior
            console.log(`[${now}] ❌ Tentativa 2 falhou. Aguardando 10s...`);
            await this.sleep(10000);
            
            this.client.forceReset();
            
            console.log(`[${now}] 🔄 Tentativa 3: Última tentativa...`);
            result = await this.client.login();
            
            if (result.success) {
                console.log(`[${now}] ✅ Reconectado na terceira tentativa!`);
                try {
                    await this.bot.sendMessage(this.adminId, '🔄 *Reconexão automática realizada na 3ª tentativa\\!*', { parse_mode: 'MarkdownV2' });
                } catch (e) {}
                return;
            }

            // Todas as tentativas falharam
            console.log(`[${now}] ❌ TODAS AS TENTATIVAS FALHARAM!`);
            console.log(`[${now}] ❌ Erro:`, result.error || result.status || 'Desconhecido');
            
            try {
                await this.bot.sendMessage(this.adminId, 
                    '🚨 *FALHA CRÍTICA NA RECONEXÃO\\!*\n\n' +
                    'Todas as 3 tentativas falharam\\.\n' +
                    'Pode ser necessário reiniciar o bot manualmente\\.\n\n' +
                    '`pm2 restart gerencia\\-bot`', 
                    { parse_mode: 'MarkdownV2' }
                );
            } catch (e) {}

        } catch (error) {
            console.error(`[${now}] ❌ Erro crítico na verificação:`, error.message);
            console.error(error.stack);
        }
        
        console.log(`[${now}] ==========================================\n`);
    }

    // Helper para delay
    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    startAutoReconnect(intervalMinutes = 60) {
        const intervalMs = intervalMinutes * 60 * 1000;
        
        console.log(`⏰ Auto-reconexão configurada para cada ${intervalMinutes} minutos`);
        
        // Verifica imediatamente ao iniciar
        this.checkAndReconnect();
        
        // Configura intervalo
        this.reconnectInterval = setInterval(() => {
            this.checkAndReconnect();
        }, intervalMs);
    }

    stopAutoReconnect() {
        if (this.reconnectInterval) {
            clearInterval(this.reconnectInterval);
            console.log('⏰ Auto-reconexão desativada');
        }
    }

    // ==================== INICIAR ====================

    start() {
        console.log('🤖 Bot iniciado!');
        console.log(`👤 Admin ID: ${this.adminId}`);
        
        // Inicia verificação automática a cada 30 minutos
        this.startAutoReconnect(30);
    }
}

module.exports = GerenciaBot;
