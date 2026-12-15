import { act, renderHook } from "@testing-library/react";

import { comecarGravacao, type Gravacao } from "./gravacao";
import { AMOSTRAS_MINIMAS } from "./texto";
import { transcrever } from "./transcritor";
import { useDitado } from "./useDitado";

vi.mock("./gravacao", () => ({ comecarGravacao: vi.fn() }));
vi.mock("./transcritor", () => ({ transcrever: vi.fn() }));

const comecar = vi.mocked(comecarGravacao);
const transcreverMock = vi.mocked(transcrever);

function adiada<T>() {
  let resolver!: (valor: T) => void;
  let rejeitar!: (motivo: unknown) => void;
  const promessa = new Promise<T>((res, rej) => {
    resolver = res;
    rejeitar = rej;
  });
  return { promessa, resolver, rejeitar };
}

/** Uma gravação falsa que devolve áudio suficiente para transcrever. */
function gravacaoFalsa(): Gravacao & { descartar: ReturnType<typeof vi.fn> } {
  return {
    parar: vi.fn(() => Promise.resolve(new Float32Array(AMOSTRAS_MINIMAS + 10).fill(0.5))),
    descartar: vi.fn(),
  };
}

async function esperar(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useDitado", () => {
  afterEach(() => vi.clearAllMocks());

  it("com chave, desmontar durante a gravação não solta o microfone e o texto chega ao campo novo", async () => {
    const gravacao = gravacaoFalsa();
    comecar.mockResolvedValue(gravacao);
    transcreverMock.mockResolvedValue("olá mundo");

    const primeiro = vi.fn();
    const antigo = renderHook(() => useDitado(primeiro, "teste:gravando"));
    act(() => antigo.result.current.alternar());
    await esperar();
    expect(antigo.result.current.fase).toBe("gravando");

    antigo.unmount();
    expect(gravacao.descartar).not.toHaveBeenCalled();

    const segundo = vi.fn();
    const novo = renderHook(() => useDitado(segundo, "teste:gravando"));
    expect(novo.result.current.fase).toBe("gravando");
    act(() => novo.result.current.alternar());
    await esperar();

    expect(segundo).toHaveBeenCalledWith("olá mundo");
    expect(primeiro).not.toHaveBeenCalled();
    expect(novo.result.current.fase).toBe("parado");
  });

  it("com chave, texto que termina sem campo montado é entregue quando o campo volta", async () => {
    comecar.mockResolvedValue(gravacaoFalsa());
    const pedido = adiada<string>();
    transcreverMock.mockReturnValue(pedido.promessa);

    const antigo = renderHook(() => useDitado(vi.fn(), "teste:transcrevendo"));
    act(() => antigo.result.current.alternar());
    await esperar();
    act(() => antigo.result.current.alternar());
    await esperar();
    expect(antigo.result.current.fase).toBe("transcrevendo");

    antigo.unmount();
    await act(async () => {
      pedido.resolver("texto que chegou depois");
      await pedido.promessa;
    });
    await esperar();

    const novoCampo = vi.fn();
    const novo = renderHook(() => useDitado(novoCampo, "teste:transcrevendo"));
    expect(novoCampo).toHaveBeenCalledWith("texto que chegou depois");
    expect(novo.result.current.fase).toBe("parado");
  });

  it("na falha guarda o áudio, transcreve de novo e o X descarta", async () => {
    comecar.mockResolvedValue(gravacaoFalsa());
    transcreverMock.mockRejectedValueOnce(new Error("modelo ainda baixando")).mockResolvedValueOnce("segunda vez");

    const aoTranscrever = vi.fn();
    const { result } = renderHook(() => useDitado(aoTranscrever, "teste:falha"));
    act(() => result.current.alternar());
    await esperar();
    act(() => result.current.alternar());
    await esperar();

    expect(result.current.erro).not.toBeNull();
    expect(result.current.temAudioGuardado).toBe(true);
    const enviado = transcreverMock.mock.calls[0]?.[0];

    act(() => result.current.transcreverDeNovo());
    await esperar();

    expect(aoTranscrever).toHaveBeenCalledWith("segunda vez");
    expect(result.current.erro).toBeNull();
    expect(result.current.temAudioGuardado).toBe(false);
    // Cada tentativa recebe a própria cópia do áudio.
    expect(transcreverMock.mock.calls[1]?.[0]).not.toBe(enviado);
    expect(transcreverMock.mock.calls[1]?.[0]).toEqual(enviado);

    // Nova falha: o X fecha o aviso e joga o áudio fora.
    transcreverMock.mockRejectedValueOnce(new Error("falhou"));
    act(() => result.current.alternar());
    await esperar();
    act(() => result.current.alternar());
    await esperar();
    expect(result.current.temAudioGuardado).toBe(true);
    act(() => result.current.fecharErro());
    expect(result.current.erro).toBeNull();
    expect(result.current.temAudioGuardado).toBe(false);
    act(() => result.current.transcreverDeNovo());
    await esperar();
    expect(transcreverMock).toHaveBeenCalledTimes(3);
  });

  it("sem chave, desmontar ainda descarta a gravação", async () => {
    const gravacao = gravacaoFalsa();
    comecar.mockResolvedValue(gravacao);

    const aoTranscrever = vi.fn();
    const { result, unmount } = renderHook(() => useDitado(aoTranscrever));
    act(() => result.current.alternar());
    await esperar();
    expect(result.current.fase).toBe("gravando");

    unmount();
    expect(gravacao.descartar).toHaveBeenCalledTimes(1);
    expect(aoTranscrever).not.toHaveBeenCalled();
  });
});
