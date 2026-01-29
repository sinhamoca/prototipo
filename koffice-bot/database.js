/* ========================================
   DATABASE - Armazenamento de revendedores salvos (JSON)
   ======================================== */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class ResellerDatabase {
  constructor() {
    this.dbPath = path.join(__dirname, 'resellers.json');
    this.data = { resellers: {}, stats: { totalRecharged: 0, totalRecharges: 0 } };
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.dbPath)) {
        const content = fs.readFileSync(this.dbPath, 'utf8');
        this.data = JSON.parse(content);
        console.log(`[DB] Carregados ${Object.keys(this.data.resellers).length} revendedores`);
      } else {
        this.save();
        console.log('[DB] Banco de dados criado');
      }
    } catch (error) {
      console.error('[DB] Erro ao carregar banco:', error.message);
      this.data = { resellers: {}, stats: { totalRecharged: 0, totalRecharges: 0 } };
    }
  }

  save() {
    try {
      fs.writeFileSync(this.dbPath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (error) {
      console.error('[DB] Erro ao salvar banco:', error.message);
    }
  }

  // ========================================
  // SALVAR/ATUALIZAR REVENDEDOR
  // ========================================
  saveReseller(reseller, creditsAdded = 0) {
    const now = new Date().toISOString();
    const existing = this.data.resellers[reseller.id];
    
    if (existing) {
      // Atualizar existente
      this.data.resellers[reseller.id] = {
        ...existing,
        username: reseller.username || existing.username,
        email: reseller.email || existing.email,
        credits: reseller.credits || existing.credits,
        master: reseller.master || existing.master,
        status: reseller.status || existing.status,
        last_recharge_at: now,
        total_recharged: (existing.total_recharged || 0) + creditsAdded,
        recharge_count: (existing.recharge_count || 0) + 1,
        updated_at: now
      };
    } else {
      // Inserir novo
      this.data.resellers[reseller.id] = {
        id: reseller.id,
        username: reseller.username,
        email: reseller.email || '',
        credits: reseller.credits || 0,
        master: reseller.master || '',
        status: reseller.status || 'Ativo',
        last_recharge_at: now,
        total_recharged: creditsAdded,
        recharge_count: 1,
        created_at: now,
        updated_at: now
      };
    }
    
    // Atualizar estatísticas globais
    this.data.stats.totalRecharged += creditsAdded;
    this.data.stats.totalRecharges += 1;
    
    this.save();
    console.log(`[DB] Revendedor ${reseller.username} (${reseller.id}) salvo`);
  }

  // ========================================
  // LISTAR TODOS REVENDEDORES SALVOS
  // ========================================
  getAllResellers() {
    const resellers = Object.values(this.data.resellers);
    // Ordenar por última recarga (mais recente primeiro)
    return resellers.sort((a, b) => {
      const dateA = new Date(a.last_recharge_at || 0);
      const dateB = new Date(b.last_recharge_at || 0);
      return dateB - dateA;
    });
  }

  // ========================================
  // BUSCAR REVENDEDOR POR ID
  // ========================================
  getResellerById(id) {
    return this.data.resellers[id] || null;
  }

  // ========================================
  // BUSCAR REVENDEDOR POR USERNAME
  // ========================================
  getResellerByUsername(username) {
    const lower = username.toLowerCase();
    return Object.values(this.data.resellers).find(r => 
      r.username.toLowerCase().includes(lower)
    );
  }

  // ========================================
  // ATUALIZAR CRÉDITOS APÓS RECARGA
  // ========================================
  updateCreditsAfterRecharge(resellerId, creditsAdded, newTotal = null) {
    const reseller = this.data.resellers[resellerId];
    if (!reseller) return;
    
    const now = new Date().toISOString();
    
    if (newTotal !== null) {
      reseller.credits = newTotal;
    } else {
      reseller.credits = (reseller.credits || 0) + creditsAdded;
    }
    
    reseller.last_recharge_at = now;
    reseller.total_recharged = (reseller.total_recharged || 0) + creditsAdded;
    reseller.recharge_count = (reseller.recharge_count || 0) + 1;
    reseller.updated_at = now;
    
    // Atualizar estatísticas globais
    this.data.stats.totalRecharged += creditsAdded;
    this.data.stats.totalRecharges += 1;
    
    this.save();
  }

  // ========================================
  // REMOVER REVENDEDOR
  // ========================================
  removeReseller(id) {
    if (this.data.resellers[id]) {
      delete this.data.resellers[id];
      this.save();
      console.log(`[DB] Revendedor ${id} removido`);
    }
  }

  // ========================================
  // ESTATÍSTICAS
  // ========================================
  getStats() {
    return {
      totalResellers: Object.keys(this.data.resellers).length,
      totalCreditsRecharged: this.data.stats.totalRecharged || 0,
      totalRecharges: this.data.stats.totalRecharges || 0
    };
  }
}

export default ResellerDatabase;
