// services/captchaProcessor.js - Pré-processamento avançado de captcha v2
const sharp = require('sharp');

/**
 * Processa o SVG do captcha para melhorar reconhecimento OCR
 * 
 * Melhorias v2:
 * - Detecção de linha colorida independente da cor (qualquer cor saturada)
 * - Fundo preto com texto branco (melhor para OCR)
 * - Remoção mais agressiva da linha
 * - Dilatação para preencher gaps deixados pela linha
 */

// Limpar atributos duplicados do SVG
function cleanSvg(svgContent) {
  let cleanedSvg = svgContent;
  cleanedSvg = cleanedSvg.replace(/(<svg[^>]*width="[^"]*"[^>]*)(width="[^"]*")/gi, '$1');
  cleanedSvg = cleanedSvg.replace(/(<svg[^>]*height="[^"]*"[^>]*)(height="[^"]*")/gi, '$1');
  return cleanedSvg;
}

/**
 * Detecta se um pixel é uma cor saturada (linha colorida do captcha)
 * A linha pode ser de QUALQUER cor: verde, amarelo, vermelho, azul, branco, etc.
 */
function isColoredLine(r, g, b) {
  // Calcular saturação e brilho
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const diff = max - min;
  const brightness = (r + g + b) / 3;
  
  // Linha branca/clara: muito brilhante
  if (brightness > 200 && diff < 30) {
    return true;
  }
  
  // Linha colorida saturada: diferença significativa entre canais
  if (diff > 40 && max > 100) {
    return true;
  }
  
  // Linha com cor predominante forte
  if (max > 150 && (max - brightness) > 30) {
    return true;
  }
  
  return false;
}

/**
 * Detecta se um pixel faz parte do texto do captcha
 * O texto é cinza médio (não muito escuro, não muito claro)
 */
function isTextPixel(r, g, b) {
  const brightness = (r + g + b) / 3;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const saturation = max > 0 ? (max - min) / max : 0;
  
  // Texto é cinza (baixa saturação) com brilho médio
  // Ajustado para pegar tons de cinza entre 50-180
  if (saturation < 0.3 && brightness > 50 && brightness < 180) {
    return true;
  }
  
  return false;
}

/**
 * Processamento STANDARD - Fundo preto, texto branco
 * Melhor performance nos testes
 */
async function processCaptcha(svgContent) {
  const cleanedSvg = cleanSvg(svgContent);
  
  // Converter SVG para PNG com resolução aumentada
  const { data, info } = await sharp(Buffer.from(cleanedSvg))
    .resize(300, 150, {
      kernel: sharp.kernel.lanczos3,
      fit: 'fill'
    })
    .raw()
    .toBuffer({ resolveWithObject: true });
  
  const { width, height, channels } = info;
  const processedData = Buffer.alloc(width * height);
  
  // Primeira passada: identificar pixels
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const grayIdx = y * width + x;
      
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      
      // Ignorar região do topo (texto "Captcha")
      if (y < height * 0.15) {
        processedData[grayIdx] = 0; // Preto
        continue;
      }
      
      // Remover linha colorida
      if (isColoredLine(r, g, b)) {
        processedData[grayIdx] = 0; // Preto (fundo)
        continue;
      }
      
      // Detectar texto
      if (isTextPixel(r, g, b)) {
        processedData[grayIdx] = 255; // Branco (texto)
      } else {
        processedData[grayIdx] = 0; // Preto (fundo)
      }
    }
  }
  
  // Segunda passada: dilatar levemente para preencher gaps da linha removida
  const dilatedData = Buffer.alloc(width * height);
  const dilateRadius = 1;
  
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      
      // Se já é branco, mantém
      if (processedData[idx] === 255) {
        dilatedData[idx] = 255;
        continue;
      }
      
      // Verificar vizinhos - se tem vizinho branco, pode ser gap da linha
      let hasWhiteNeighbor = false;
      let whiteCount = 0;
      
      for (let dy = -dilateRadius; dy <= dilateRadius; dy++) {
        for (let dx = -dilateRadius; dx <= dilateRadius; dx++) {
          const ny = y + dy;
          const nx = x + dx;
          if (ny >= 0 && ny < height && nx >= 0 && nx < width) {
            if (processedData[ny * width + nx] === 255) {
              whiteCount++;
            }
          }
        }
      }
      
      // Se tem pelo menos 2 vizinhos brancos, provavelmente é parte do texto
      if (whiteCount >= 2) {
        dilatedData[idx] = 255;
      } else {
        dilatedData[idx] = 0;
      }
    }
  }
  
  // Reconstruir imagem
  const finalBuffer = await sharp(dilatedData, {
    raw: { width, height, channels: 1 }
  })
    .png()
    .toBuffer();
  
  return finalBuffer;
}

/**
 * Processamento OPTIMIZED v2 - Também com fundo preto agora
 */
async function processCaptchaOptimized(svgContent) {
  const cleanedSvg = cleanSvg(svgContent);
  
  const { data, info } = await sharp(Buffer.from(cleanedSvg))
    .resize(350, 175, { // Resolução um pouco maior
      kernel: sharp.kernel.lanczos3,
      fit: 'fill'
    })
    .raw()
    .toBuffer({ resolveWithObject: true });
  
  const { width, height, channels } = info;
  const processedData = Buffer.alloc(width * height);
  
  // Analisar histograma para threshold adaptativo
  const brightnessHist = new Array(256).fill(0);
  
  for (let i = 0; i < data.length; i += channels) {
    const brightness = Math.round((data[i] + data[i + 1] + data[i + 2]) / 3);
    brightnessHist[brightness]++;
  }
  
  // Encontrar picos (fundo escuro e texto cinza)
  let bgPeak = 0, bgPeakVal = 0;
  let textPeak = 0, textPeakVal = 0;
  
  // Fundo está nos valores baixos (0-60)
  for (let i = 0; i < 60; i++) {
    if (brightnessHist[i] > bgPeakVal) {
      bgPeakVal = brightnessHist[i];
      bgPeak = i;
    }
  }
  
  // Texto está nos valores médios (60-180)
  for (let i = 60; i < 180; i++) {
    if (brightnessHist[i] > textPeakVal) {
      textPeakVal = brightnessHist[i];
      textPeak = i;
    }
  }
  
  // Threshold entre fundo e texto
  const threshold = Math.round((bgPeak + textPeak) / 2) + 10;
  
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const grayIdx = y * width + x;
      
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const brightness = (r + g + b) / 3;
      
      // Ignorar topo
      if (y < height * 0.12) {
        processedData[grayIdx] = 0;
        continue;
      }
      
      // Remover linha colorida (qualquer cor saturada ou muito clara)
      if (isColoredLine(r, g, b)) {
        processedData[grayIdx] = 0;
        continue;
      }
      
      // Usar threshold adaptativo
      if (brightness > threshold && brightness < 200) {
        processedData[grayIdx] = 255;
      } else {
        processedData[grayIdx] = 0;
      }
    }
  }
  
  // Aplicar leve dilatação
  const dilatedData = applyDilation(processedData, width, height, 1);
  
  const finalBuffer = await sharp(dilatedData, {
    raw: { width, height, channels: 1 }
  })
    .sharpen({ sigma: 0.5 })
    .png()
    .toBuffer();
  
  return finalBuffer;
}

/**
 * Processamento ADAPTIVE - Threshold local por região
 */
async function processCaptchaAdaptive(svgContent) {
  const cleanedSvg = cleanSvg(svgContent);
  
  const { data, info } = await sharp(Buffer.from(cleanedSvg))
    .resize(300, 150, { kernel: sharp.kernel.lanczos3 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  
  const { width, height, channels } = info;
  
  // Converter para grayscale removendo linha colorida
  const grayData = new Array(width * height);
  
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const grayIdx = y * width + x;
      
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      
      // Ignorar topo
      if (y < height * 0.15) {
        grayData[grayIdx] = 0;
        continue;
      }
      
      // Linha colorida -> preto
      if (isColoredLine(r, g, b)) {
        grayData[grayIdx] = 0;
        continue;
      }
      
      // Grayscale
      grayData[grayIdx] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }
  
  // Threshold adaptativo por região
  const processedData = Buffer.alloc(width * height);
  const blockSize = 20;
  
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const pixel = grayData[idx];
      
      // Já é preto (linha removida ou topo)
      if (pixel === 0) {
        processedData[idx] = 0;
        continue;
      }
      
      // Calcular média local
      let sum = 0;
      let count = 0;
      
      for (let dy = -blockSize; dy <= blockSize; dy++) {
        for (let dx = -blockSize; dx <= blockSize; dx++) {
          const ny = y + dy;
          const nx = x + dx;
          if (ny >= 0 && ny < height && nx >= 0 && nx < width) {
            const val = grayData[ny * width + nx];
            if (val > 0) { // Ignorar pixels já zerados
              sum += val;
              count++;
            }
          }
        }
      }
      
      const localMean = count > 0 ? sum / count : 50;
      
      // Pixel mais claro que a média local = texto
      if (pixel > localMean + 5 && pixel > 40) {
        processedData[idx] = 255;
      } else {
        processedData[idx] = 0;
      }
    }
  }
  
  // Dilatação
  const dilatedData = applyDilation(processedData, width, height, 1);
  
  const finalBuffer = await sharp(dilatedData, {
    raw: { width, height, channels: 1 }
  })
    .png()
    .toBuffer();
  
  return finalBuffer;
}

/**
 * Aplicar dilatação morfológica
 */
function applyDilation(data, width, height, radius) {
  const result = Buffer.alloc(width * height);
  
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      
      if (data[idx] === 255) {
        result[idx] = 255;
        continue;
      }
      
      // Contar vizinhos brancos
      let whiteNeighbors = 0;
      
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (dy === 0 && dx === 0) continue;
          const ny = y + dy;
          const nx = x + dx;
          if (ny >= 0 && ny < height && nx >= 0 && nx < width) {
            if (data[ny * width + nx] === 255) {
              whiteNeighbors++;
            }
          }
        }
      }
      
      // Se tem vizinhos suficientes, provavelmente é parte do caractere
      result[idx] = whiteNeighbors >= 2 ? 255 : 0;
    }
  }
  
  return result;
}

/**
 * Nova estratégia: CLEAN - Foco em remoção limpa da linha
 */
async function processCaptchaClean(svgContent) {
  const cleanedSvg = cleanSvg(svgContent);
  
  const { data, info } = await sharp(Buffer.from(cleanedSvg))
    .resize(400, 200, { kernel: sharp.kernel.lanczos3 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  
  const { width, height, channels } = info;
  const processedData = Buffer.alloc(width * height);
  
  // Primeira passada: detectar onde está a linha
  // A linha é geralmente fina e atravessa a imagem
  const linePixels = new Set();
  
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      
      if (isColoredLine(r, g, b)) {
        linePixels.add(y * width + x);
        // Também marcar vizinhos próximos (linha tem espessura)
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const ny = y + dy;
            const nx = x + dx;
            if (ny >= 0 && ny < height && nx >= 0 && nx < width) {
              linePixels.add(ny * width + nx);
            }
          }
        }
      }
    }
  }
  
  // Segunda passada: processar imagem evitando a linha
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const grayIdx = y * width + x;
      
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      
      // Ignorar topo
      if (y < height * 0.1) {
        processedData[grayIdx] = 0;
        continue;
      }
      
      // Se está na região da linha, preto
      if (linePixels.has(grayIdx)) {
        processedData[grayIdx] = 0;
        continue;
      }
      
      // Detectar texto (cinza médio)
      const brightness = (r + g + b) / 3;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const saturation = max > 0 ? (max - min) / max : 0;
      
      // Texto é cinza com saturação baixa
      if (saturation < 0.25 && brightness > 45 && brightness < 170) {
        processedData[grayIdx] = 255;
      } else {
        processedData[grayIdx] = 0;
      }
    }
  }
  
  // Dilatação mais forte para reconectar caracteres
  const dilatedData = applyDilation(processedData, width, height, 1);
  const dilatedData2 = applyDilation(dilatedData, width, height, 1);
  
  const finalBuffer = await sharp(dilatedData2, {
    raw: { width, height, channels: 1 }
  })
    .png()
    .toBuffer();
  
  return finalBuffer;
}

module.exports = {
  processCaptcha,
  processCaptchaOptimized,
  processCaptchaAdaptive,
  processCaptchaClean,
  cleanSvg,
  isColoredLine,
  isTextPixel
};