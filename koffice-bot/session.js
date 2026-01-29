/* ========================================
   KOFFICE SESSION MANAGER
   Gerencia login e sessão do painel Koffice
   ======================================== */

import axios from 'axios';
import * as cheerio from 'cheerio';

class KofficeSession {
  constructor(config) {
    this.domain = config.domain.replace(/\/$/, '');
    this.username = config.username;
    this.password = config.password;
    this.anticaptchaKey = config.anticaptchaKey;
    
    this.cookies = {};
    this.loggedIn = false;
    this.loginCount = 0;
    this.sessionStartTime = null;
    this.lastCheckTime = null;
    
    this.client = axios.create({
      timeout: 30000,
      validateStatus: () => true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7'
      }
    });
    
    this.onLog = null; // Callback para logs
  }

  log(message, type = 'INFO') {
    const timestamp = new Date().toISOString();
    const logLine = `[${timestamp}] [SESSION] [${type}] ${message}`;
    console.log(logLine);
    if (this.onLog) this.onLog(logLine);
  }

  async delay(seconds) {
    return new Promise(resolve => setTimeout(resolve, seconds * 1000));
  }

  getCookieString() {
    return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  }

  saveCookies(response) {
    if (response.headers['set-cookie']) {
      response.headers['set-cookie'].forEach(cookie => {
        const match = cookie.match(/^([^=]+)=([^;]+)/);
        if (match) this.cookies[match[1]] = match[2];
      });
    }
  }

  getSessionInfo() {
    const duration = this.sessionStartTime 
      ? Math.floor((Date.now() - this.sessionStartTime.getTime()) / 1000 / 60)
      : 0;
    
    return {
      loggedIn: this.loggedIn,
      duration,
      loginCount: this.loginCount,
      sessionStart: this.sessionStartTime,
      lastCheck: this.lastCheckTime
    };
  }

  // ========================================
  // OBTER CSRF TOKEN
  // ========================================
  async getCsrfToken() {
    const response = await this.client.get(`${this.domain}/login/`);
    this.saveCookies(response);
    
    const $ = cheerio.load(response.data);
    const csrfToken = $('input[name="csrf_token"]').val();
    const hcaptchaSiteKey = $('.h-captcha').attr('data-sitekey') || $('[data-sitekey]').attr('data-sitekey');
    
    if (!csrfToken) throw new Error('CSRF Token não encontrado');
    
    return { csrfToken, hasHCaptcha: !!hcaptchaSiteKey, hcaptchaSiteKey };
  }

  // ========================================
  // RESOLVER HCAPTCHA
  // ========================================
  async solveHCaptcha(siteKey) {
    if (!this.anticaptchaKey) throw new Error('Anti-Captcha key não configurada');
    
    this.log('Resolvendo hCaptcha...');
    
    const createTask = await axios.post('https://api.anti-captcha.com/createTask', {
      clientKey: this.anticaptchaKey,
      task: { type: 'HCaptchaTaskProxyless', websiteURL: `${this.domain}/login/`, websiteKey: siteKey }
    }, { timeout: 30000 });

    if (createTask.data.errorId !== 0) {
      throw new Error(`Anti-Captcha: ${createTask.data.errorDescription}`);
    }
    
    const taskId = createTask.data.taskId;
    this.log(`Task Anti-Captcha: ${taskId}`);

    for (let i = 0; i < 60; i++) {
      await this.delay(3);
      
      const result = await axios.post('https://api.anti-captcha.com/getTaskResult', {
        clientKey: this.anticaptchaKey, taskId
      }, { timeout: 30000 });
      
      if ((i + 1) % 10 === 0) {
        this.log(`Aguardando captcha... ${(i + 1) * 3}s`);
      }
      
      if (result.data.status === 'ready') {
        this.log(`hCaptcha resolvido em ${(i + 1) * 3}s!`, 'SUCCESS');
        return result.data.solution.gRecaptchaResponse;
      }
      
      if (result.data.errorId !== 0) {
        throw new Error(`Anti-Captcha: ${result.data.errorDescription}`);
      }
    }
    
    throw new Error('Timeout resolvendo captcha (3 min)');
  }

  // ========================================
  // FAZER LOGIN
  // ========================================
  async login() {
    this.log('Iniciando login...');
    const startTime = Date.now();
    
    try {
      // 1. CSRF + detectar captcha
      const { csrfToken, hasHCaptcha, hcaptchaSiteKey } = await this.getCsrfToken();
      this.log(`CSRF obtido. hCaptcha: ${hasHCaptcha ? 'SIM' : 'NÃO'}`);
      
      // 2. Resolver captcha se necessário
      let captchaToken = null;
      if (hasHCaptcha) {
        captchaToken = await this.solveHCaptcha(hcaptchaSiteKey);
      }
      
      // 3. Fazer login
      const payload = new URLSearchParams({
        try_login: '1',
        csrf_token: csrfToken,
        username: this.username,
        password: this.password
      });
      
      if (captchaToken) {
        payload.append('g-recaptcha-response', captchaToken);
        payload.append('h-captcha-response', captchaToken);
      }
      
      const loginResponse = await this.client.post(`${this.domain}/login/`, payload.toString(), {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Cookie': this.getCookieString(),
          'Referer': `${this.domain}/login/`
        },
        maxRedirects: 0
      });
      
      this.saveCookies(loginResponse);
      
      // 4. Seguir redirects
      let currentResponse = loginResponse;
      while ((currentResponse.status === 302 || currentResponse.status === 301) && currentResponse.headers.location) {
        const location = currentResponse.headers.location;
        if (location.includes('login')) throw new Error('Credenciais inválidas');
        
        const fullUrl = location.startsWith('http') ? location : `${this.domain}${location}`;
        currentResponse = await this.client.get(fullUrl, {
          headers: { 'Cookie': this.getCookieString() },
          maxRedirects: 0
        });
        this.saveCookies(currentResponse);
      }
      
      // 5. Verificar login
      const html = currentResponse.data.toString();
      if (html.includes('logout') || html.includes('sair') || html.includes('dashboard')) {
        this.loggedIn = true;
        this.loginCount++;
        this.sessionStartTime = new Date();
        this.lastCheckTime = new Date();
        
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        this.log(`LOGIN #${this.loginCount} OK em ${elapsed}s`, 'SUCCESS');
        
        return true;
      }
      
      throw new Error('Não foi possível validar login');
      
    } catch (error) {
      this.log(`Erro no login: ${error.message}`, 'ERROR');
      this.loggedIn = false;
      throw error;
    }
  }

  // ========================================
  // VERIFICAR SESSÃO
  // ========================================
  async checkSession() {
    try {
      const response = await this.client.get(`${this.domain}/clients/`, {
        headers: { 'Cookie': this.getCookieString() },
        maxRedirects: 5
      });
      
      this.saveCookies(response);
      this.lastCheckTime = new Date();
      
      const html = response.data.toString();
      const finalUrl = response.request?.res?.responseUrl || response.config.url;
      
      const hasLoginForm = html.includes('csrf_token') && html.includes('try_login');
      
      if (finalUrl.includes('login') || hasLoginForm) {
        this.log('Sessão expirou!', 'WARNING');
        this.loggedIn = false;
        return false;
      }
      
      if (html.includes('logout') || html.includes('sair')) {
        return true;
      }
      
      return response.status === 200 && !hasLoginForm;
      
    } catch (error) {
      this.log(`Erro ao verificar sessão: ${error.message}`, 'ERROR');
      return false;
    }
  }

  // ========================================
  // GARANTIR SESSÃO ATIVA
  // ========================================
  async ensureLoggedIn() {
    // Se nunca logou ou não tem cookies, fazer login
    if (!this.loggedIn || Object.keys(this.cookies).length === 0) {
      this.log('Sessão não iniciada, fazendo login...');
      await this.login();
      return;
    }
    
    // Verificar se sessão ainda está ativa
    const isActive = await this.checkSession();
    if (!isActive) {
      this.log('Sessão expirou, re-logando...');
      await this.login();
    }
  }
}

export default KofficeSession;
