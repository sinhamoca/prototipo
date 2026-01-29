require('dotenv').config();
const GerenciaBot = require('./bot');

// Valida variáveis de ambiente
const requiredEnvVars = [
    'TELEGRAM_BOT_TOKEN',
    'TELEGRAM_ADMIN_ID',
    'GERENCIA_EMAIL',
    'GERENCIA_PASSWORD'
];

const missingVars = requiredEnvVars.filter(v => !process.env[v]);

if (missingVars.length > 0) {
    console.error('❌ Variáveis de ambiente faltando:');
    missingVars.forEach(v => console.error(`   - ${v}`));
    console.error('\nCrie um arquivo .env com as variáveis necessárias.');
    process.exit(1);
}

// Inicia o bot
const bot = new GerenciaBot(
    process.env.TELEGRAM_BOT_TOKEN,
    process.env.TELEGRAM_ADMIN_ID,
    process.env.GERENCIA_EMAIL,
    process.env.GERENCIA_PASSWORD
);
bot.start();

console.log(`
╔═══════════════════════════════════════════════════╗
║        🤖 GerenciaApp Telegram Bot                ║
╠═══════════════════════════════════════════════════╣
║  Status: Rodando                                  ║
║  Admin ID: ${process.env.TELEGRAM_ADMIN_ID.padEnd(38)}║
║  Painel: gerenciaapp.top                          ║
╚═══════════════════════════════════════════════════╝
`);

// Graceful shutdown
process.on('SIGINT', () => {
    console.log('\n👋 Encerrando bot...');
    process.exit(0);
});

process.on('SIGTERM', () => {
    console.log('\n👋 Encerrando bot...');
    process.exit(0);
});
