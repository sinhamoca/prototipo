const axios = require('axios');
const tough = require('tough-cookie');
const { wrapper } = require('axios-cookiejar-support');
const fs = require('fs');
const path = require('path');

class GerenciaAppClient {
    constructor(options = {}) {
        this.baseURL = options.baseURL || 'https://www.gerenciaapp.top';
        this.email = options.email;
        this.password = options.password;
        this.cookieJar = new tough.CookieJar();
        this.cookieFile = options.cookieFile || path.join(__dirname, '.cookies.json');
        
        this.client = wrapper(axios.create({
            baseURL: this.baseURL,
            jar: this.cookieJar,
            withCredentials: true,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            },
            maxRedirects: 0,
            validateStatus: () => true,
            timeout: 30000
        }));

        this.xsrfToken = null;
        this.inertiaVersion = null;
        this.isLoggedIn = false;
    }

    // ==================== GERENCIAMENTO DE COOKIES ====================

    async saveCookies() {
        try {
            const cookieData = {
                cookies: await this.cookieJar.serialize(),
                xsrfToken: this.xsrfToken,
                inertiaVersion: this.inertiaVersion,
                savedAt: new Date().toISOString()
            };
            fs.writeFileSync(this.cookieFile, JSON.stringify(cookieData, null, 2));
            return true;
        } catch (error) {
            return false;
        }
    }

    async loadCookies() {
        try {
            if (!fs.existsSync(this.cookieFile)) {
                return false;
            }

            const data = JSON.parse(fs.readFileSync(this.cookieFile, 'utf8'));
            
            const savedAt = new Date(data.savedAt);
            const hoursAgo = (Date.now() - savedAt.getTime()) / (1000 * 60 * 60);
            
            if (hoursAgo > 24) {
                this.clearCookies();
                return false;
            }

            this.cookieJar = await tough.CookieJar.deserialize(data.cookies);
            
            this.client = wrapper(axios.create({
                baseURL: this.baseURL,
                jar: this.cookieJar,
                withCredentials: true,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                    'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
                },
                maxRedirects: 0,
                validateStatus: () => true,
                timeout: 30000
            }));

            this.xsrfToken = data.xsrfToken;
            this.inertiaVersion = data.inertiaVersion;
            
            return true;
        } catch (error) {
            return false;
        }
    }

    clearCookies() {
        try {
            if (fs.existsSync(this.cookieFile)) {
                fs.unlinkSync(this.cookieFile);
            }
            this.isLoggedIn = false;
        } catch (e) {}
    }

    // Força reset completo do cliente (recria tudo do zero)
    forceReset() {
        console.log('[GerenciaClient] 🔄 Forçando reset completo do cliente...');
        
        // Limpa cookies salvos
        this.clearCookies();
        
        // Recria o cookie jar
        this.cookieJar = new tough.CookieJar();
        
        // Recria o cliente HTTP
        this.client = wrapper(axios.create({
            baseURL: this.baseURL,
            jar: this.cookieJar,
            withCredentials: true,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            },
            maxRedirects: 0,
            validateStatus: () => true,
            timeout: 30000
        }));
        
        // Limpa tokens
        this.xsrfToken = null;
        this.inertiaVersion = null;
        this.isLoggedIn = false;
        
        console.log('[GerenciaClient] ✅ Reset completo realizado');
    }

    // ==================== HELPERS ====================

    extractXsrfToken() {
        const cookies = this.cookieJar.getCookiesSync(this.baseURL);
        const xsrfCookie = cookies.find(c => c.key === 'XSRF-TOKEN');
        if (xsrfCookie) {
            this.xsrfToken = decodeURIComponent(xsrfCookie.value);
            return this.xsrfToken;
        }
        return null;
    }

    extractInertiaVersion(html) {
        if (!html || typeof html !== 'string') return null;
        const match = html.match(/version['":\s]+['"]([a-f0-9]+)['"]/);
        if (match) {
            this.inertiaVersion = match[1];
            return this.inertiaVersion;
        }
        return null;
    }

    extractInertiaData(html) {
        if (!html || typeof html !== 'string') return null;
        
        const pageMatch = html.match(/data-page="([^"]+)"/);
        if (pageMatch) {
            try {
                const decoded = pageMatch[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
                return JSON.parse(decoded);
            } catch (e) {}
        }
        return null;
    }

    // ==================== AUTENTICAÇÃO ====================

    async checkSession() {
        try {
            console.log('[GerenciaClient] 🔍 Verificando sessão...');
            const response = await this.client.get('/dashboard', {
                headers: { 'Accept': 'text/html,application/xhtml+xml' }
            });

            console.log('[GerenciaClient] 📥 Status da verificação:', response.status);

            if (response.status === 302) {
                const location = response.headers.location || '';
                console.log('[GerenciaClient] 🔀 Redirect:', location);
                if (location.includes('login')) {
                    console.log('[GerenciaClient] ❌ Sessão expirada (redirect para login)');
                    return false;
                }
            }

            if (response.status === 200 && typeof response.data === 'string') {
                if (response.data.includes('Dashboard') && !response.data.includes('Login</title>')) {
                    console.log('[GerenciaClient] ✅ Sessão válida');
                    return true;
                }
                console.log('[GerenciaClient] ❌ Página não é dashboard');
            }
            
            console.log('[GerenciaClient] ❌ Sessão inválida');
            return false;
        } catch (error) {
            console.log('[GerenciaClient] ❌ Erro ao verificar sessão:', error.message);
            return false;
        }
    }

    async initSession() {
        try {
            const response = await this.client.get('/', {
                headers: { 'Accept': 'text/html,application/xhtml+xml' }
            });
            this.extractXsrfToken();
            this.extractInertiaVersion(response.data);
            return true;
        } catch (error) {
            return false;
        }
    }

    async login(email, password) {
        try {
            console.log('[GerenciaClient] 🔐 Iniciando login...');
            
            if (!this.xsrfToken) {
                console.log('[GerenciaClient] 📝 Inicializando sessão...');
                await this.initSession();
            }

            if (!this.xsrfToken) {
                console.log('[GerenciaClient] ❌ Falha ao obter XSRF token');
                return { success: false, error: 'Falha ao obter XSRF token' };
            }

            console.log('[GerenciaClient] 📤 Enviando credenciais...');
            const response = await this.client.post('/login', {
                email: email || this.email,
                password: password || this.password,
                remember: true
            }, {
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'text/html, application/xhtml+xml',
                    'X-Requested-With': 'XMLHttpRequest',
                    'X-XSRF-TOKEN': this.xsrfToken,
                    'X-Inertia': 'true',
                    'Origin': this.baseURL,
                    'Referer': this.baseURL + '/'
                }
            });

            console.log('[GerenciaClient] 📥 Resposta:', response.status);
            this.extractXsrfToken();

            if (response.status === 302) {
                const location = response.headers.location || '';
                console.log('[GerenciaClient] 🔀 Redirect para:', location);
                if (location.includes('dashboard')) {
                    this.isLoggedIn = true;
                    console.log('[GerenciaClient] ✅ Login bem sucedido!');
                    return { success: true, redirect: location };
                }
            }

            if (response.status === 200) {
                this.isLoggedIn = true;
                console.log('[GerenciaClient] ✅ Login bem sucedido!');
                return { success: true };
            }

            console.log('[GerenciaClient] ❌ Login falhou - status:', response.status);
            return { success: false, status: response.status };
        } catch (error) {
            console.log('[GerenciaClient] ❌ Erro no login:', error.message);
            return { success: false, error: error.message };
        }
    }

    async init() {
        const cookiesLoaded = await this.loadCookies();
        
        if (cookiesLoaded) {
            const sessionValid = await this.checkSession();
            if (sessionValid) {
                this.isLoggedIn = true;
                this.extractXsrfToken();
                return { success: true, cached: true };
            }
            this.clearCookies();
        }

        await this.initSession();
        const loginResult = await this.login();
        
        if (loginResult.success) {
            await this.saveCookies();
        }
        
        return loginResult;
    }

    // ==================== PÁGINAS ====================

    async getPage(pagePath) {
        try {
            const response = await this.client.get(pagePath, {
                headers: {
                    'Accept': 'text/html,application/xhtml+xml',
                    'X-Requested-With': 'XMLHttpRequest',
                    'Referer': this.baseURL + '/'
                }
            });

            if (response.status === 302) {
                const location = response.headers.location;
                if (location && !location.includes('login')) {
                    return this.getPage(location.replace(this.baseURL, ''));
                }
                return { error: 'Sessão expirada', status: 302 };
            }

            if (response.status === 200 && typeof response.data === 'string') {
                if (!this.inertiaVersion) {
                    this.extractInertiaVersion(response.data);
                }
                const inertiaData = this.extractInertiaData(response.data);
                if (inertiaData) return inertiaData;
                return { html: response.data, length: response.data.length };
            }

            return response.data;
        } catch (error) {
            return { error: error.message };
        }
    }

    async getDashboard() {
        const data = await this.getPage('/dashboard');
        return data;
    }

    // ==================== USUÁRIOS ====================

    async getUsers(page = 1) {
        return this.getPage(`/users?page=${page}`);
    }

    async searchUsers(search, page = 1) {
        return this.getPage(`/users?search=${encodeURIComponent(search)}&page=${page}`);
    }

    async findUser(search) {
        const result = await this.searchUsers(search, 1);
        if (result?.props?.users) {
            const users = result.props.users.data || result.props.users;
            if (Array.isArray(users) && users.length > 0) {
                return users[0];
            }
        }
        return null;
    }

    // ==================== CRIAR USUÁRIO ====================

    async createUser({ mac_device, server_name, m3u8_list, expire_date, dns, whatsapp }) {
        this.extractXsrfToken();

        if (!expire_date) {
            const nextYear = new Date();
            nextYear.setFullYear(nextYear.getFullYear() + 1);
            expire_date = nextYear.toISOString().split('T')[0];
        }

        const payload = {
            modo_selecao: 1,
            mac_device: mac_device || '00:00:00:00:00:00',
            server_name: server_name || 'Novo Usuario',
            account_username: '',
            account_password: '',
            xteam_username: '',
            xteam_password: '',
            dns: dns || '',
            dnsOptions: '',
            m3u8_list: m3u8_list || '',
            url_epg: '',
            price: '',
            ranking_app_id: '',
            plan_id: '',
            expire_date: expire_date,
            whatsapp: whatsapp || ''
        };

        try {
            const response = await this.client.post('/users', payload, {
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'text/html, application/xhtml+xml',
                    'X-Requested-With': 'XMLHttpRequest',
                    'X-XSRF-TOKEN': this.xsrfToken,
                    'X-Inertia': 'true',
                    'X-Inertia-Version': this.inertiaVersion || '',
                    'Origin': this.baseURL,
                    'Referer': `${this.baseURL}/users`
                }
            });

            if (response.status === 302 || response.status === 200) {
                return { 
                    success: true,
                    user: {
                        server_name: payload.server_name,
                        mac_device: payload.mac_device,
                        m3u8_list: payload.m3u8_list,
                        expire_date: payload.expire_date
                    }
                };
            }

            if (response.status === 422) {
                return { success: false, errors: response.data, status: 422 };
            }

            return { success: false, status: response.status };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    async addUser(serverName, mac, m3u8, expireDays = 365) {
        const expireDate = new Date();
        expireDate.setDate(expireDate.getDate() + expireDays);
        
        return this.createUser({
            server_name: serverName,
            mac_device: mac,
            m3u8_list: m3u8,
            expire_date: expireDate.toISOString().split('T')[0]
        });
    }

    // ==================== EDITAR USUÁRIO ====================

    async updateUser(userId, updateData) {
        this.extractXsrfToken();

        try {
            const response = await this.client.post(`/users/${userId}`, updateData, {
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'text/html, application/xhtml+xml',
                    'X-Requested-With': 'XMLHttpRequest',
                    'X-XSRF-TOKEN': this.xsrfToken,
                    'X-Inertia': 'true',
                    'X-Inertia-Version': this.inertiaVersion || '',
                    'Origin': this.baseURL,
                    'Referer': `${this.baseURL}/users`
                }
            });

            if (response.status === 302 || response.status === 200) {
                return { success: true, status: response.status };
            }

            if (response.status === 422) {
                return { success: false, errors: response.data, status: 422 };
            }

            return { success: false, status: response.status };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    async editUser(search, newData) {
        const user = await this.findUser(search);
        
        if (!user) {
            return { success: false, error: 'Usuário não encontrado' };
        }

        const payload = {
            modo_selecao: user.modo_selecao || 1,
            mac_device: newData.mac_device ?? user.mac_device,
            server_name: newData.server_name ?? user.server_name,
            account_username: user.email,
            account_password: '',
            xteam_username: user.xteam_username || null,
            xteam_password: user.xteam_password || null,
            dns: user.dns || null,
            m3u8_list: newData.m3u8_list ?? user.m3u8_list,
            url_epg: user.url_epg || null,
            price: user.price || null,
            ranking_app_id: undefined,
            plan_id: user.plan_id || null,
            expire_date: newData.expire_date ?? user.expire_account
        };

        const result = await this.updateUser(user.id, payload);
        
        if (result.success) {
            return { 
                success: true, 
                user: {
                    id: user.id,
                    name: payload.server_name,
                    mac_device: payload.mac_device,
                    m3u8_list: payload.m3u8_list,
                    expire_date: payload.expire_date
                }
            };
        }

        return result;
    }

    // ==================== DELETAR USUÁRIO ====================

    async deleteUserById(userId) {
        this.extractXsrfToken();

        try {
            const response = await this.client.delete(`/users/${userId}`, {
                headers: {
                    'Accept': 'application/json, text/html',
                    'X-Requested-With': 'XMLHttpRequest',
                    'X-XSRF-TOKEN': this.xsrfToken,
                    'Origin': this.baseURL,
                    'Referer': `${this.baseURL}/users`
                }
            });

            if (response.status === 200) {
                return { success: true, message: response.data?.message || 'Usuário excluído' };
            }

            return { success: false, status: response.status };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    async deleteUser(search) {
        const user = await this.findUser(search);
        
        if (!user) {
            return { success: false, error: 'Usuário não encontrado' };
        }

        const result = await this.deleteUserById(user.id);
        result.user = user;
        return result;
    }
}

module.exports = { GerenciaAppClient };
