import { useCallback, useEffect, useId, useRef, useSyncExternalStore } from "react";

import { comecarGravacao, type Gravacao } from "./gravacao";
import { AMOSTRAS_MINIMAS, juntarDitado, mensagemDoErroDeDitado } from "./texto";
import { transcrever } from "./transcritor";

export type FaseDoDitado = "parado" | "pedindo-microfone" | "gravando" | "transcrevendo";

export interface Ditado {
  fase: FaseDoDitado;
  /** Progresso do primeiro download do modelo (0 a 100), ou null fora dele. */
  baixando: number | null;
  erro: string | null;
  /** A transcrição falhou e o áudio ficou guardado: dá para transcrever de novo. */
  temAudioGuardado: boolean;
  /** Começa a gravar; se já está gravando, para e transcreve. */
  alternar: () => void;
  /** Para a gravação e joga o áudio fora. */
  descartar: () => void;
  /** Tenta de novo a transcrição do áudio guardado. */
  transcreverDeNovo: () => void;
  /** Fecha o aviso de erro e joga fora o áudio guardado, se houver. */
  fecharErro: () => void;
}

interface EstadoDoDitado {
  fase: FaseDoDitado;
  baixando: number | null;
  erro: string | null;
  temAudioGuardado: boolean;
}

/** Um ditado em andamento, vivo fora do componente para sobreviver a remontagens. */
interface Entrada {
  /** Imutável: trocado a cada mudança, é o snapshot do useSyncExternalStore. */
  estado: EstadoDoDitado;
  gravacao: Gravacao | null;
  /** Áudio da última gravação, guardado até o texto chegar. */
  audio: Float32Array | null;
  /** Texto que terminou sem campo montado: vai para o próximo campo da mesma chave. */
  textoPendente: string | null;
  /** Quem recebe o texto agora (o campo montado), ou null. */
  entregar: ((texto: string) => void) | null;
  ouvintes: Set<() => void>;
  /** Falso quando o ditado sem chave foi desmontado: o que chegar depois é jogado fora. */
  viva: boolean;
}

const ESTADO_INICIAL: EstadoDoDitado = { fase: "parado", baixando: null, erro: null, temAudioGuardado: false };

const entradas = new Map<string, Entrada>();

function obterEntrada(chave: string): Entrada {
  let entrada = entradas.get(chave);
  if (entrada === undefined) {
    entrada = {
      estado: ESTADO_INICIAL,
      gravacao: null,
      audio: null,
      textoPendente: null,
      entregar: null,
      ouvintes: new Set(),
      viva: true,
    };
    entradas.set(chave, entrada);
  }
  return entrada;
}

function atualizar(entrada: Entrada, mudanca: Partial<EstadoDoDitado>): void {
  if (!entrada.viva) return;
  entrada.estado = { ...entrada.estado, ...mudanca };
  for (const ouvinte of entrada.ouvintes) ouvinte();
}

function entregarTexto(entrada: Entrada, texto: string): void {
  if (entrada.entregar !== null) entrada.entregar(texto);
  else entrada.textoPendente = juntarDitado(entrada.textoPendente ?? "", texto);
}

/** Transcreve o áudio guardado; ele só sai da entrada quando o texto chega. */
async function transcreverGuardado(entrada: Entrada): Promise<void> {
  const audio = entrada.audio;
  if (audio === null) return;
  atualizar(entrada, { fase: "transcrevendo", erro: null, temAudioGuardado: false });
  try {
    // Cópia: o original é transferido ao worker e sumiria se a transcrição falhasse.
    const texto = await transcrever(audio.slice(), (progresso) => {
      atualizar(entrada, { baixando: progresso < 100 ? progresso : null });
    });
    if (!entrada.viva) return;
    entrada.audio = null;
    if (texto !== "") entregarTexto(entrada, texto);
  } catch (motivo) {
    atualizar(entrada, { erro: mensagemDoErroDeDitado(motivo) });
  } finally {
    atualizar(entrada, { baixando: null, fase: "parado", temAudioGuardado: entrada.audio !== null });
  }
}

function alternarEntrada(entrada: Entrada): void {
  const { fase } = entrada.estado;
  if (fase === "parado") {
    entrada.audio = null;
    atualizar(entrada, { erro: null, temAudioGuardado: false, fase: "pedindo-microfone" });
    comecarGravacao().then(
      (nova) => {
        if (!entrada.viva) {
          nova.descartar();
          return;
        }
        entrada.gravacao = nova;
        atualizar(entrada, { fase: "gravando" });
      },
      (motivo: unknown) => {
        atualizar(entrada, { erro: mensagemDoErroDeDitado(motivo), fase: "parado" });
      },
    );
    return;
  }
  if (fase !== "gravando" || entrada.gravacao === null) return;

  const atual = entrada.gravacao;
  entrada.gravacao = null;
  atualizar(entrada, { fase: "transcrevendo" });
  void (async () => {
    let audio: Float32Array;
    try {
      audio = await atual.parar();
    } catch (motivo) {
      atualizar(entrada, { erro: mensagemDoErroDeDitado(motivo), fase: "parado" });
      return;
    }
    if (!entrada.viva) return;
    if (audio.length < AMOSTRAS_MINIMAS) {
      atualizar(entrada, { fase: "parado" });
      return;
    }
    entrada.audio = audio;
    await transcreverGuardado(entrada);
  })();
}

function descartarEntrada(entrada: Entrada): void {
  entrada.gravacao?.descartar();
  entrada.gravacao = null;
  if (entrada.estado.fase === "gravando") atualizar(entrada, { fase: "parado" });
}

/**
 * Ditado por voz: grava do microfone e transcreve com o Whisper local.
 * O texto chega por `aoTranscrever`, quando a transcrição termina.
 *
 * Com `chave`, o ditado vive fora do componente: desmontar (sair da tela
 * cheia, fechar o terminal) não solta o microfone nem perde a transcrição; o
 * texto que terminar sem campo montado é entregue ao próximo campo com a
 * mesma chave. Sem chave, desmontar descarta a gravação e o texto.
 */
export function useDitado(aoTranscrever: (texto: string) => void, chave?: string): Ditado {
  const idLocal = useId();
  const persistente = chave !== undefined;
  const chaveEfetiva = chave ?? `local:${idLocal}`;
  // Sempre a função mais nova: a transcrição termina depois de vários renders.
  const ultimoAoTranscrever = useRef(aoTranscrever);
  ultimoAoTranscrever.current = aoTranscrever;

  const assinar = useCallback(
    (ouvinte: () => void) => {
      const entrada = obterEntrada(chaveEfetiva);
      entrada.ouvintes.add(ouvinte);
      return () => {
        entrada.ouvintes.delete(ouvinte);
      };
    },
    [chaveEfetiva],
  );
  const estado = useSyncExternalStore(assinar, () => obterEntrada(chaveEfetiva).estado);

  useEffect(() => {
    const entrada = obterEntrada(chaveEfetiva);
    const entregar = (texto: string) => ultimoAoTranscrever.current(texto);
    entrada.entregar = entregar;
    if (entrada.textoPendente !== null) {
      const pendente = entrada.textoPendente;
      entrada.textoPendente = null;
      entregar(pendente);
    }
    return () => {
      if (entrada.entregar === entregar) entrada.entregar = null;
      if (!persistente) {
        entrada.gravacao?.descartar();
        entrada.gravacao = null;
        entrada.viva = false;
        entradas.delete(chaveEfetiva);
      }
    };
  }, [chaveEfetiva, persistente]);

  const alternar = useCallback(() => alternarEntrada(obterEntrada(chaveEfetiva)), [chaveEfetiva]);
  const descartar = useCallback(() => descartarEntrada(obterEntrada(chaveEfetiva)), [chaveEfetiva]);
  const transcreverDeNovo = useCallback(() => {
    const entrada = obterEntrada(chaveEfetiva);
    if (entrada.estado.fase === "parado") void transcreverGuardado(entrada);
  }, [chaveEfetiva]);
  const fecharErro = useCallback(() => {
    const entrada = obterEntrada(chaveEfetiva);
    entrada.audio = null;
    atualizar(entrada, { erro: null, temAudioGuardado: false });
  }, [chaveEfetiva]);

  return { ...estado, alternar, descartar, transcreverDeNovo, fecharErro };
}
