/* ========================================
   KOFFICE API
   Funções para interagir com o painel Koffice
   ======================================== */

class KofficeAPI {
  constructor(session) {
    this.session = session;
    this.domain = session.domain;
  }

  log(message, type = 'INFO') {
    const timestamp = new Date().toISOString();
    console.log(`[${timestamp}] [API] [${type}] ${message}`);
  }

  // ========================================
  // BUSCAR CLIENTES POR NOME
  // ========================================
  async searchClients(searchTerm, limit = 10) {
    await this.session.ensureLoggedIn();
    
    this.log(`Buscando clientes: "${searchTerm}"`);
    
    try {
      // Montar payload do DataTables
      const payload = new URLSearchParams();
      payload.append('get_clients', '');
      payload.append('draw', '1');
      payload.append('start', '0');
      payload.append('length', limit.toString());
      payload.append('search[value]', searchTerm);
      payload.append('search[regex]', 'false');
      payload.append('order[0][column]', '0');
      payload.append('order[0][dir]', 'desc');
      payload.append('filter_value', '#');
      payload.append('reseller_id', '-1');
      
      // Adicionar colunas (0-9)
      for (let i = 0; i < 10; i++) {
        payload.append(`columns[${i}][data]`, i.toString());
        payload.append(`columns[${i}][name]`, '');
        payload.append(`columns[${i}][searchable]`, 'true');
        payload.append(`columns[${i}][orderable]`, 'true');
        payload.append(`columns[${i}][search][value]`, '');
        payload.append(`columns[${i}][search][regex]`, 'false');
      }
      
      const url = `${this.domain}/clients/api/?get_clients`;
      const cookies = this.session.getCookieString();
      
      this.log(`URL: ${url}`);
      this.log(`Cookies: ${cookies ? cookies.substring(0, 50) + '...' : 'NENHUM'}`);
      this.log(`Sessão logada: ${this.session.loggedIn}`);
      
      // USAR O CLIENT DA SESSÃO em vez de axios direto
      const response = await this.session.client.post(
        url,
        payload.toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': cookies,
            'Referer': `${this.domain}/clients/`,
            'X-Requested-With': 'XMLHttpRequest'
          },
          timeout: 30000
        }
      );
      
      // Salvar novos cookies se retornados
      this.session.saveCookies(response);
      
      this.log(`Status HTTP: ${response.status}`);
      this.log(`Tipo resposta: ${typeof response.data}`);
      
      if (typeof response.data === 'string') {
        this.log(`Resposta (string): ${response.data.substring(0, 300)}`);
        
        // Verificar se é página de login
        if (response.data.includes('login') || response.data.includes('csrf_token')) {
          // Sessão expirou, fazer re-login e tentar novamente
          this.log('Sessão expirou, re-logando...', 'WARNING');
          this.session.loggedIn = false;
          await this.session.login();
          
          // Tentar novamente após re-login
          return await this.searchClients(searchTerm, limit);
        }
      } else {
        this.log(`Resposta (JSON): ${JSON.stringify(response.data).substring(0, 300)}`);
      }
      
      if (response.status !== 200) {
        throw new Error(`HTTP ${response.status}`);
      }
      
      const data = response.data;
      
      if (!data.data || !Array.isArray(data.data)) {
        throw new Error(`Resposta inválida da API: ${JSON.stringify(data).substring(0, 200)}`);
      }
      
      // Parsear clientes
      const clients = data.data.map(row => this.parseClientRow(row));
      
      this.log(`Encontrados ${clients.length} clientes`, 'SUCCESS');
      
      return {
        success: true,
        total: data.recordsFiltered,
        clients
      };
      
    } catch (error) {
      this.log(`Erro ao buscar clientes: ${error.message}`, 'ERROR');
      return {
        success: false,
        error: error.message,
        clients: []
      };
    }
  }

  // ========================================
  // PARSEAR LINHA DO CLIENTE
  // ========================================
  parseClientRow(row) {
    // row[0] = ID do cliente
    // row[1] = Usuário (pode ter HTML)
    // row[2] = Senha
    // row[3] = Data de criação
    // row[4] = Validade
    // row[5] = Revendedor
    // row[6] = Telas
    // row[7] = Nome (HTML)
    // row[8] = Status (HTML)
    
    // Função para limpar HTML
    const stripHtml = (str) => {
      if (!str) return '';
      return str.replace(/<[^>]+>/g, '').trim();
    };
    
    // Extrair nome do HTML
    let name = row[7] || '';
    const nameMatch = name.match(/data-original-title="([^"]+)"/);
    if (nameMatch) {
      name = nameMatch[1];
    } else {
      name = stripHtml(name);
    }
    
    // Extrair username (limpar HTML se tiver)
    let username = row[1] || '';
    username = stripHtml(username);
    
    // Extrair status do HTML
    let status = row[8] || '';
    if (status.includes('badge-success')) {
      status = 'Ativo';
    } else if (status.includes('badge-danger')) {
      status = 'Bloqueado';
    } else if (status.includes('badge-warning')) {
      status = 'Expirado';
    } else {
      status = stripHtml(status) || 'Desconhecido';
    }
    
    return {
      id: row[0],
      username: username,
      password: row[2],
      createdAt: row[3],
      expiresAt: row[4],
      reseller: row[5],
      screens: row[6],
      name: name,
      status: status
    };
  }

  // ========================================
  // RENOVAR CLIENTE
  // ========================================
  async renewClient(clientId, months) {
    await this.session.ensureLoggedIn();
    
    this.log(`Renovando cliente ${clientId} por ${months} mês(es)...`);
    
    try {
      const response = await this.session.client.post(
        `${this.domain}/clients/api/?renew_client_plus&client_id=${clientId}&months=${months}`,
        '',
        {
          headers: {
            'Cookie': this.session.getCookieString(),
            'Referer': `${this.domain}/clients/`,
            'Origin': this.domain,
            'X-Requested-With': 'XMLHttpRequest'
          },
          timeout: 30000
        }
      );
      
      // Salvar novos cookies
      this.session.saveCookies(response);
      
      // Verificar se sessão expirou
      if (typeof response.data === 'string' && response.data.includes('login')) {
        this.log('Sessão expirou durante renovação, re-logando...', 'WARNING');
        this.session.loggedIn = false;
        await this.session.login();
        return await this.renewClient(clientId, months);
      }
      
      // Verificar resposta
      if (response.status === 200) {
        if (response.data && typeof response.data === 'object') {
          if (response.data.result === 'success') {
            this.log(`Cliente ${clientId} renovado!`, 'SUCCESS');
            return {
              success: true,
              clientId,
              months,
              data: response.data
            };
          } else if (response.data.result === 'failed') {
            throw new Error(response.data.msg || 'Falha na renovação');
          }
        }
        
        // Resposta string
        if (typeof response.data === 'string') {
          const lower = response.data.toLowerCase();
          if (lower.includes('success') || lower === 'ok') {
            this.log(`Cliente ${clientId} renovado!`, 'SUCCESS');
            return { success: true, clientId, months };
          }
        }
      }
      
      throw new Error(`Resposta inesperada: ${JSON.stringify(response.data)}`);
      
    } catch (error) {
      this.log(`Erro ao renovar: ${error.message}`, 'ERROR');
      return {
        success: false,
        error: error.message,
        clientId,
        months
      };
    }
  }

  // ========================================
  // BUSCAR CLIENTE POR ID
  // ========================================
  async getClientById(clientId) {
    // Busca pelo ID como termo de pesquisa
    const result = await this.searchClients(clientId, 50);
    
    if (result.success && result.clients.length > 0) {
      // Encontrar o cliente exato
      const client = result.clients.find(c => c.id === clientId.toString());
      if (client) {
        return { success: true, client };
      }
    }
    
    return { success: false, error: 'Cliente não encontrado' };
  }

  // ========================================
  // BUSCAR REVENDEDORES POR NOME
  // ========================================
  async searchResellers(searchTerm, limit = 10) {
    await this.session.ensureLoggedIn();
    
    this.log(`Buscando revendedores: "${searchTerm}"`);
    
    try {
      // Montar payload do DataTables
      const payload = new URLSearchParams();
      payload.append('get_resellers', '');
      payload.append('draw', '1');
      payload.append('start', '0');
      payload.append('length', limit.toString());
      payload.append('search[value]', searchTerm);
      payload.append('search[regex]', 'false');
      payload.append('order[0][column]', '0');
      payload.append('order[0][dir]', 'desc');
      
      // Adicionar colunas (0-9)
      for (let i = 0; i < 10; i++) {
        payload.append(`columns[${i}][data]`, i.toString());
        payload.append(`columns[${i}][name]`, '');
        payload.append(`columns[${i}][searchable]`, 'true');
        payload.append(`columns[${i}][orderable]`, 'true');
        payload.append(`columns[${i}][search][value]`, '');
        payload.append(`columns[${i}][search][regex]`, 'false');
      }
      
      const url = `${this.domain}/resellers/api/?get_resellers`;
      const cookies = this.session.getCookieString();
      
      this.log(`URL: ${url}`);
      
      const response = await this.session.client.post(
        url,
        payload.toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': cookies,
            'Referer': `${this.domain}/resellers/`,
            'X-Requested-With': 'XMLHttpRequest'
          },
          timeout: 30000
        }
      );
      
      this.session.saveCookies(response);
      
      if (typeof response.data === 'string') {
        if (response.data.includes('login') || response.data.includes('csrf_token')) {
          this.log('Sessão expirou, re-logando...', 'WARNING');
          this.session.loggedIn = false;
          await this.session.login();
          return await this.searchResellers(searchTerm, limit);
        }
      }
      
      if (response.status !== 200) {
        throw new Error(`HTTP ${response.status}`);
      }
      
      const data = response.data;
      
      if (!data.data || !Array.isArray(data.data)) {
        throw new Error(`Resposta inválida da API`);
      }
      
      // Parsear revendedores
      const resellers = data.data.map(row => this.parseResellerRow(row));
      
      this.log(`Encontrados ${resellers.length} revendedores`, 'SUCCESS');
      
      return {
        success: true,
        total: data.recordsFiltered,
        resellers
      };
      
    } catch (error) {
      this.log(`Erro ao buscar revendedores: ${error.message}`, 'ERROR');
      return {
        success: false,
        error: error.message,
        resellers: []
      };
    }
  }

  // ========================================
  // PARSEAR LINHA DO REVENDEDOR
  // ========================================
  parseResellerRow(row) {
    // row[0] = ID do revendedor
    // row[1] = Username
    // row[2] = Email
    // row[3] = Data de criação
    // row[4] = IP
    // row[5] = Créditos
    // row[6] = ? (vazio)
    // row[7] = Master/Pai
    // row[8] = Status (HTML)
    // row[9] = Ações (HTML)
    
    const stripHtml = (str) => {
      if (!str) return '';
      return str.replace(/<[^>]+>/g, '').trim();
    };
    
    // Extrair status do HTML
    let status = row[8] || '';
    if (status.includes('badge-success')) {
      status = 'Ativo';
    } else if (status.includes('badge-danger')) {
      status = 'Bloqueado';
    } else {
      status = stripHtml(status) || 'Desconhecido';
    }
    
    return {
      id: row[0],
      username: row[1],
      email: row[2],
      createdAt: row[3],
      ip: row[4],
      credits: parseInt(row[5]) || 0,
      master: row[7],
      status: status
    };
  }

  // ========================================
  // CRIAR TESTE RÁPIDO
  // ========================================
  async createFastTest() {
    await this.session.ensureLoggedIn();
    
    this.log('Criando teste rápido...');
    
    try {
      const url = `${this.domain}/dashboard/api/?fast_test`;
      
      const payload = new URLSearchParams();
      payload.append('fast_test', '');
      
      const response = await this.session.client.post(
        url,
        payload.toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': this.session.getCookieString(),
            'Referer': `${this.domain}/dashboard/`,
            'Origin': this.domain,
            'X-Requested-With': 'XMLHttpRequest'
          },
          timeout: 30000
        }
      );
      
      this.session.saveCookies(response);
      
      // Verificar se sessão expirou
      if (typeof response.data === 'string' && response.data.includes('login')) {
        this.log('Sessão expirou, re-logando...', 'WARNING');
        this.session.loggedIn = false;
        await this.session.login();
        return await this.createFastTest();
      }
      
      if (response.status === 200 && response.data) {
        if (response.data.result === 'success') {
          this.log('Teste criado com sucesso!', 'SUCCESS');
          
          // Extrair dados da mensagem HTML
          const message = response.data.message || '';
          
          // Extrair user e password
          const userMatch = message.match(/User:\s*(\d+)/);
          const passMatch = message.match(/Password:\s*(\d+)/);
          const validMatch = message.match(/Valid Until:\s*([^\<]+)/);
          const ssMatch = message.match(/SS:\s*(http[^\<]+)/);
          
          return {
            success: true,
            user: userMatch ? userMatch[1] : null,
            password: passMatch ? passMatch[1] : null,
            validUntil: validMatch ? validMatch[1].trim() : null,
            shortUrl: ssMatch ? ssMatch[1].trim() : null,
            rawMessage: message
          };
        }
      }
      
      throw new Error(`Resposta inesperada: ${JSON.stringify(response.data)}`);
      
    } catch (error) {
      this.log(`Erro ao criar teste: ${error.message}`, 'ERROR');
      return {
        success: false,
        error: error.message
      };
    }
  }

  // ========================================
  // OBTER MENSAGEM RÁPIDA DO CLIENTE (DADOS REAIS)
  // ========================================
  async getClientFastMessage(clientId) {
    await this.session.ensureLoggedIn();
    
    this.log(`Obtendo mensagem rápida do cliente ${clientId}...`);
    
    try {
      const url = `${this.domain}/clients/api/?fast_message&client_id=${clientId}`;
      
      const payload = new URLSearchParams();
      payload.append('fast_message', '');
      payload.append('client_id', clientId);
      
      const response = await this.session.client.post(
        url,
        payload.toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': this.session.getCookieString(),
            'Referer': `${this.domain}/clients/`,
            'Origin': this.domain,
            'X-Requested-With': 'XMLHttpRequest'
          },
          timeout: 30000
        }
      );
      
      this.session.saveCookies(response);
      
      // Verificar se sessão expirou
      if (typeof response.data === 'string' && response.data.includes('login')) {
        this.log('Sessão expirou, re-logando...', 'WARNING');
        this.session.loggedIn = false;
        await this.session.login();
        return await this.getClientFastMessage(clientId);
      }
      
      if (response.status === 200 && response.data) {
        if (response.data.result === 'success') {
          this.log('Mensagem obtida com sucesso!', 'SUCCESS');
          
          const message = response.data.message || '';
          
          // Extrair dados
          const userMatch = message.match(/User:\s*\*?\s*(\d+)/);
          const passMatch = message.match(/Password:\s*\*?\s*(\d+)/);
          const validMatch = message.match(/Valid Until:\s*\*?\s*([^\<\n]+)/);
          const ssMatch = message.match(/SS:\s*\*?\s*(http[^\<\s]+)/);
          const m3uMatch = message.match(/TS\s*-?\s*(http[^\<\n]+)/);
          const epgMatch = message.match(/EPG:\s*\*?\s*(http[^\<\n]+)/);
          
          return {
            success: true,
            clientId,
            user: userMatch ? userMatch[1] : null,
            password: passMatch ? passMatch[1] : null,
            validUntil: validMatch ? validMatch[1].trim() : null,
            shortUrl: ssMatch ? ssMatch[1].trim() : null,
            m3uUrl: m3uMatch ? m3uMatch[1].trim() : null,
            epgUrl: epgMatch ? epgMatch[1].trim() : null,
            rawMessage: message
          };
        }
      }
      
      throw new Error(`Resposta inesperada: ${JSON.stringify(response.data)}`);
      
    } catch (error) {
      this.log(`Erro ao obter mensagem: ${error.message}`, 'ERROR');
      return {
        success: false,
        error: error.message
      };
    }
  }

  // ========================================
  // RESETAR ATRIBUTO DO CLIENTE (username/password)
  // ========================================
  async resetClientAttribute(clientId, attribute) {
    await this.session.ensureLoggedIn();
    
    this.log(`Resetando ${attribute} do cliente ${clientId}...`);
    
    try {
      const url = `${this.domain}/clients/api/?reset&client_id=${clientId}&attribute=${attribute}`;
      
      const payload = new URLSearchParams();
      payload.append('reset', '');
      payload.append('client_id', clientId);
      payload.append('attribute', attribute);
      
      const response = await this.session.client.post(
        url,
        payload.toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': this.session.getCookieString(),
            'Referer': `${this.domain}/clients/`,
            'Origin': this.domain,
            'X-Requested-With': 'XMLHttpRequest'
          },
          timeout: 30000
        }
      );
      
      this.session.saveCookies(response);
      
      if (typeof response.data === 'string' && response.data.includes('login')) {
        this.log('Sessão expirou, re-logando...', 'WARNING');
        this.session.loggedIn = false;
        await this.session.login();
        return await this.resetClientAttribute(clientId, attribute);
      }
      
      if (response.status === 200 && response.data) {
        if (response.data.result === 'success') {
          this.log(`${attribute} resetado: ${response.data.attribute_value}`, 'SUCCESS');
          return {
            success: true,
            attribute,
            newValue: response.data.attribute_value
          };
        }
      }
      
      throw new Error(`Falha ao resetar ${attribute}`);
      
    } catch (error) {
      this.log(`Erro ao resetar ${attribute}: ${error.message}`, 'ERROR');
      return {
        success: false,
        error: error.message
      };
    }
  }

  // ========================================
  // EDITAR NOME/NOTAS DO CLIENTE
  // ========================================
  async editClientNotes(clientId, notes) {
    await this.session.ensureLoggedIn();
    
    this.log(`Editando notas do cliente ${clientId}...`);
    
    try {
      const url = `${this.domain}/clients/edit/${clientId}/`;
      
      const payload = new URLSearchParams();
      payload.append('action', 'edit_client');
      payload.append('client_id', clientId);
      payload.append('email', '');
      payload.append('phone_number', '');
      payload.append('reseller_notes', notes);
      // Bouquets padrão
      payload.append('bouquets[]', '1');
      payload.append('bouquets[]', '2');
      payload.append('bouquets[]', '3');
      payload.append('bouquets[]', '4');
      
      const response = await this.session.client.post(
        url,
        payload.toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': this.session.getCookieString(),
            'Referer': `${this.domain}/clients/edit/${clientId}/`,
            'Origin': this.domain
          },
          timeout: 30000,
          maxRedirects: 0,
          validateStatus: (status) => status >= 200 && status < 400
        }
      );
      
      this.session.saveCookies(response);
      
      // 302 redirect significa sucesso
      if (response.status === 302 || response.status === 200) {
        this.log(`Notas atualizadas para: ${notes}`, 'SUCCESS');
        return {
          success: true,
          clientId,
          notes
        };
      }
      
      throw new Error('Falha ao editar notas');
      
    } catch (error) {
      // Axios trata redirect como erro se maxRedirects: 0
      if (error.response && error.response.status === 302) {
        this.log(`Notas atualizadas para: ${notes}`, 'SUCCESS');
        return {
          success: true,
          clientId,
          notes
        };
      }
      
      this.log(`Erro ao editar notas: ${error.message}`, 'ERROR');
      return {
        success: false,
        error: error.message
      };
    }
  }

  // ========================================
  // ADICIONAR CRÉDITOS AO REVENDEDOR
  // ========================================
  async addCredits(resellerId, credits) {
    await this.session.ensureLoggedIn();
    
    this.log(`Adicionando ${credits} créditos ao revendedor ${resellerId}...`);
    
    try {
      const timestamp = Date.now();
      const url = `${this.domain}/resellers/api/?change_credits&reseller_id=${resellerId}&credits=${credits}&timestamp=${timestamp}`;
      
      const response = await this.session.client.post(
        url,
        '',
        {
          headers: {
            'Cookie': this.session.getCookieString(),
            'Referer': `${this.domain}/resellers/`,
            'Origin': this.domain,
            'X-Requested-With': 'XMLHttpRequest'
          },
          timeout: 30000
        }
      );
      
      this.session.saveCookies(response);
      
      // Verificar se sessão expirou
      if (typeof response.data === 'string' && response.data.includes('login')) {
        this.log('Sessão expirou, re-logando...', 'WARNING');
        this.session.loggedIn = false;
        await this.session.login();
        return await this.addCredits(resellerId, credits);
      }
      
      // Verificar resposta
      if (response.status === 200) {
        if (response.data && typeof response.data === 'object') {
          if (response.data.result === 'success') {
            this.log(`${credits} créditos adicionados ao revendedor ${resellerId}!`, 'SUCCESS');
            return {
              success: true,
              resellerId,
              credits,
              data: response.data
            };
          } else if (response.data.result === 'failed') {
            throw new Error(response.data.msg || 'Falha na operação');
          }
        }
        
        if (typeof response.data === 'string') {
          const lower = response.data.toLowerCase();
          if (lower.includes('success') || lower === 'ok') {
            this.log(`${credits} créditos adicionados!`, 'SUCCESS');
            return { success: true, resellerId, credits };
          }
        }
      }
      
      throw new Error(`Resposta inesperada: ${JSON.stringify(response.data)}`);
      
    } catch (error) {
      this.log(`Erro ao adicionar créditos: ${error.message}`, 'ERROR');
      return {
        success: false,
        error: error.message,
        resellerId,
        credits
      };
    }
  }
}

export default KofficeAPI;