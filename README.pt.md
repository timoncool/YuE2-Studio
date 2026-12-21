<img src="docs/logo.png" alt="" width="112" height="112" />

# Ultimate Music Studio (UMS)

*All models. All engines. One studio.* · **ex YuE2 Studio**

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · **Português** · [Magyar](README.hu.md)

Crie música com YuE2, ACE Music V1 Flash, ACE-Step e MiniMax num único estúdio. Importe faixas e listas de reprodução, compare versões e experimente outras vozes com RVC.

[Descarregar o Ultimate Music Studio](https://github.com/timoncool/YuE2-Studio/releases/latest) · [Site do projeto](https://timoncool.github.io/YuE2-Studio/pt.html) · [Apoiar o projeto](DONATE.pt.md)

## Crie a sua primeira canção

Para Windows x64, estão disponíveis o instalador e o ZIP portátil; para Linux x86-64, o DEB e o AppImage; para Mac com Apple Silicon, o DMG. Na primeira execução, instale os componentes e os pesos necessários para o modelo escolhido.

### ACE Music V1 Flash

Em Criar, escolha ACE Music V1 Flash. Comece com acemusic.cpp e Low VRAM em Auto. Basta instalar uma das dez predefinições. Também pode usar HOT-Step-CPP ou audio.cpp.

Por padrão, o modelo decide quando terminar a música. Também pode indicar uma duração aproximada ou um limite máximo.

Com o HOT-Step-CPP e uma placa NVIDIA compatível com CUDA, pode [treinar uma LoRA Flash com as suas próprias gravações](guides/en/creating-music.md#hot-step-flash-lora).

Experimente 30 segundos. Em Estilo, escreva «synth-pop, 108 BPM, baixo quente, teclas cristalinas». Escreva a letra sob [Verse] e [Chorus]. Para um instrumental, deixe a letra em branco.

Ative ABC para compor primeiro a partitura ou desative para gerar diretamente o áudio. Se o perfil aceitar ABC, cole a notação no campo da partitura. Para experimentar uma música antiga com Flash, reutilize o prompt, mude o modelo e crie uma nova versão. Voltar a renderizar usa o motor original.

No HOT-Step-CPP, experimente o **King Balance** para realçar os detalhes da voz e dos instrumentos ou o **King Diverse** para explorar arranjos diferentes. Ambas as variantes do modelo de linguagem do Flash estão disponíveis em Q4_K_M, Q8_0 e BF16. Ambos aceitam LoRA. A geração de partituras ABC vem desativada. Você pode ativá-la ou inserir sua própria partitura.

Também na versão 6.0: Ruach FTW 4.6B v1 e v2 para YuE2, edição da letra em ecrã inteiro e análise local da dinâmica, do equilíbrio de frequências e da largura estéreo. [Guia do Flash (EN)](guides/en/creating-music.md#ace-music-v1-flash)

Abra **Criar**, escolha o ACE Music V1 Flash e um perfil instalado, introduza o estilo e a letra ou carregue um exemplo. Carregue em **Criar** e ouça a faixa pronta na **Biblioteca**.

## Migre a biblioteca

Abra **Biblioteca → Importar → Biblioteca do ACE-Step ou MiniMax**. Selecione uma biblioteca encontrada do ACE-Step Studio ou MiniMax Music3 Studio, ou carregue em **Escolher pasta do Studio antigo**. Confirme o conteúdo e o espaço necessário e carregue em **Copiar biblioteca para o YuE2**. A biblioteca original permanece no mesmo local.

[Como começar](https://timoncool.github.io/YuE2-Studio/pt.html#start) · [O que faz](https://timoncool.github.io/YuE2-Studio/pt.html#features) · [Medições de desempenho](https://timoncool.github.io/YuE2-Studio/pt.html#speed) · [Capturas de ecrã](https://timoncool.github.io/YuE2-Studio/pt.html#screenshots) · [Músicas feitas com ele](https://timoncool.github.io/YuE2-Studio/pt.html#listen)

[Instalação e migração (em inglês)](guides/en/getting-started.md) · [Criação musical (em inglês)](guides/en/creating-music.md) · [Modelos e ambientes de execução (em inglês)](guides/en/models-and-runtimes.md) · [MCP e desenvolvimento (em inglês)](guides/en/automation-and-development.md) · [Capturas e amostras (em inglês)](guides/en/showcase.md) · [Comunidade (em inglês)](guides/en/community.md)

[Licenças dos modelos (em inglês)](README.md#model-licenses)

[![Motores YuE2, MiniMax Music3, ACE-Step, HOT-Step e audio.cpp (interface em inglês)](docs/screenshots/en-18-music-engines.webp)](https://timoncool.github.io/YuE2-Studio/pt.html#screenshots)
