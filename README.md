# Nosso Caixa: orçamento da família

App de finanças para o casal controlar os gastos **em uma conta só**. É um PWA: abre no navegador do celular e se instala como app no Android ("Adicionar à tela inicial"). Funciona sem internet.

## O que ele faz

- **Importação automática pelo Open Finance**: puxa as transações das contas e cartões dos dois (via Pluggy/MeuPluggy), coloca na categoria certa e marca de quem é cada banco. Ignora pagamento de fatura, transferências entre contas próprias e aplicações, para nada ser contado em dobro. Quando você corrige uma categoria, o app aprende para as próximas importações.
- **Lançamento rápido por texto**: digite `mercado 235,90 crédito esposa`, `uber 23 ontem`, `recebi salário 6500` ou `tv 2400 10x crédito`. O app identifica o valor, a categoria, quem gastou, a forma de pagamento, a data e as parcelas.
- **Saldo da família** do mês: receitas, despesas e quanto sobrou.
- **Para onde foi o dinheiro**: gráfico por categoria.
- **Quem gastou**: divisão entre Eu, Esposa e Família (gastos da casa).
- **Resumo do mês** automático: projeção de gastos até o fim do mês, comparação com o mês anterior, maior categoria e alertas de orçamento (80% e estourado).
- **Orçamento** com limite mensal por categoria e uma sugestão de divisão 50/30/20.
- **Metas** (reserva de emergência, viagem…) com depósitos e retiradas.
- **Parcelamentos** (divide o valor total em N meses) e **despesas fixas** (repete por 12 meses).
- Filtros e busca nos lançamentos, categorias personalizáveis, nomes e cores das pessoas.
- **Backup**: exportar e importar em JSON e exportar planilha CSV (abre no Excel ou no Google Sheets).

## Visual e gamificação

- **Preto e branco**: fundo preto, destaque em branco, cinzas para hierarquia. Uma cor quente só para o fogo da sequência e o XP; vermelho só para alertas.
- **Navegação no estilo Instagram**: barra inferior (Início · Extrato · **+** · Metas · Perfil) e menu lateral pelo ☰. No computador, o menu fica fixo à esquerda e pode ser recolhido.
- **Gamificação de hábitos saudáveis** (nunca de gastar):
  - **Sequência de dias** usando o app, com 1 dia de folga sem perder a sequência;
  - **XP e níveis**, de Iniciante a Lenda;
  - **12 conquistas**, como Mês no azul, Planejador e Cartão sob controle;
  - **Desafio da semana** automático: gastar 15% menos na categoria que mais pesa;
  - **Nota de saúde financeira** de 0 a 100, explicada no Perfil;
  - **Dica do dia** de educação financeira.

## Assistente financeiro com IA (Claude Opus 5.5)

Aba **Assistente** na barra de baixo. Dá para conversar por texto ou **por voz** (🎤, reconhecimento do próprio Chrome, gratuito) e ouvir as respostas (🔊). O assistente:
- vê os números da família (3 últimos meses, categorias, cartões, metas) e busca lançamentos quando precisa;
- monta planos (sair das dívidas, cortes por categoria, reserva) e explica gastos;
- **corrige o app**: troca de categoria, limite de orçamento e criação de meta são aplicados direto; alterar valor, data ou descrição, criar e excluir pedem **Aplicar** na tela. Tudo tem **Desfazer**.

**Medição de custo:** cada mensagem registra os tokens informados pela Anthropic e o custo (US$ e R$). O topo da aba mostra o custo do mês, a média por mensagem, a projeção, o custo por tipo (pergunta, correção, planejamento) e por pessoa, além de quanto o cache economizou. Os dados somam os dois celulares.

### Como ligar (uma vez)
1. Crie uma conta em <https://console.anthropic.com>, coloque créditos e defina um **limite de gasto mensal** (ex.: US$ 40).
2. Em **API Keys**, crie uma chave.
3. No Cloudflare, Worker `nosso-caixa`:
   - **Edit code**: cole o conteúdo novo de `openfinance-worker/worker.js` → **Deploy**;
   - **Settings → Variables and Secrets → Add**: `ANTHROPIC_API_KEY` (tipo Secret) = a chave.
4. No app: aba **Assistente**. Ele usa o mesmo endereço e token do Worker configurados em Ajustes → Bancos.

A chave fica só no Worker. O Worker aceita apenas o modelo `claude-opus-5-5` e respostas de até 16 mil tokens. Os lançamentos enviados na conversa vão para os servidores da Anthropic para análise.

## Como publicar (gratuito, com GitHub Pages)

1. No GitHub, vá em **Settings → Pages**.
2. Em *Source*, escolha **Deploy from a branch**, depois a branch e a pasta `/ (root)`.
3. Abra o endereço gerado (`https://<usuario>.github.io/<repositorio>/`) no Chrome do Android e toque em **⋮ → Instalar app**.

Para testar no computador: `python3 -m http.server` nesta pasta e abra `http://localhost:8000`.

## Conta compartilhada (você + esposa em celulares diferentes)

Sem configuração, os dados ficam só no aparelho. Para os dois usarem o mesmo orçamento, conecte um projeto **gratuito** do Firebase:

1. Acesse <https://console.firebase.google.com>, clique em **Adicionar projeto** e crie o projeto (pode desativar o Analytics).
2. **Build → Authentication → Começar → Anônimo → Ativar**.
3. **Build → Firestore Database → Criar banco de dados**, no modo produção, com a região `southamerica-east1` (São Paulo).
4. Na aba **Regras** do Firestore, cole e publique:
   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{db}/documents {
       match /familias/{familia}/itens/{item} {
         allow read, write: if request.auth != null && familia.size() >= 8;
       }
     }
   }
   ```
5. Em **Configurações do projeto (⚙️) → Seus apps → Web (`</>`)**, registre o app e copie o objeto `firebaseConfig`.
6. No app, vá em **Ajustes → Conta compartilhada**, cole a configuração, invente um **código da família** difícil de adivinhar (ex.: `silva-7f3k9q2x`) e toque em **Conectar**.
7. Toque em **Copiar convite** e envie para sua esposa. No celular dela: **Ajustes → Colar convite → Usar**.

Pronto: o que um lança aparece para o outro em segundos. Offline também funciona: o app sincroniza quando a internet voltar.

> O código da família funciona como uma senha: quem tiver o convite vê e edita o orçamento. Não compartilhe com outras pessoas.

## Open Finance: gastos entrando sozinhos

Um app pessoal não pode se conectar direto ao Open Finance; só instituições autorizadas pelo Banco Central podem. Por isso o app usa o **Pluggy**, um agregador autorizado, por meio do **MeuPluggy**, que é gratuito para quem acessa os próprios dados.

```
Bancos ──Open Finance──▶ MeuPluggy ──API──▶ Worker (guarda a chave) ──▶ Nosso Caixa
```

### 1. Conectar os bancos no MeuPluggy
1. Crie uma conta em <https://meu.pluggy.ai>.
2. Conecte cada banco e cartão (Nubank, Itaú, Inter…). A autorização é feita no app do próprio banco, pelo Open Finance.
3. Sua esposa faz o mesmo com os bancos dela, na conta dela do MeuPluggy ou na mesma conta.

### 2. Criar as credenciais da API no Pluggy
1. Crie uma conta em <https://dashboard.pluggy.ai>. Ao criar, começa um período de teste. **Faça os passos abaixo durante o teste**: depois dele, o acesso aos dados do MeuPluggy continua gratuito, mas a primeira conexão precisa ser feita nesse período.
2. Na sua aplicação, adicione o conector **MeuPluggy** à lista de conectores e crie uma **Development Application**. Anote o **Client ID** e o **Client Secret**. (Guia oficial: <https://github.com/pluggyai/meu-pluggy>.)
3. Conecte o MeuPluggy pela aplicação de demonstração do Pluggy (botão *Connect*), uma vez **para cada banco**. Cada conexão gera um **Item ID**: anote todos.

### 3. Publicar o intermediário (Cloudflare Worker, grátis)
O Client Secret não deve ficar no celular, e a API do Pluggy não aceita chamadas diretas de páginas web. O arquivo `openfinance-worker/worker.js` resolve isso: guarda a chave e só permite **leitura** de contas e transações.

1. Crie uma conta em <https://dash.cloudflare.com>, vá em **Workers & Pages → Create → Create Worker** e clique em **Deploy**.
2. Clique em **Edit code**, apague o conteúdo, cole o conteúdo de `openfinance-worker/worker.js` e clique em **Deploy**.
3. Em **Settings → Variables and Secrets**, adicione estes itens como *Secret*:
   - `PLUGGY_CLIENT_ID` e `PLUGGY_CLIENT_SECRET`;
   - `APP_TOKEN`: uma senha longa inventada por você;
   - (opcional) `ALLOWED_ORIGIN`: o endereço do app, ex.: `https://seuusuario.github.io`.
4. Anote o endereço do Worker (ex.: `https://nosso-caixa-of.seuusuario.workers.dev`).

> Se preferir usar a linha de comando: `cd openfinance-worker && npx wrangler deploy`, seguido de `npx wrangler secret put PLUGGY_CLIENT_ID` (e o mesmo para as outras variáveis).

### 4. Ligar no app
Em **Ajustes → Open Finance**:
1. Informe o endereço do Worker e o `APP_TOKEN`.
2. Adicione cada **Item ID** com um nome (ex.: "Nubank dela") e de quem é a conta (Eu, Esposa ou Família).
3. Toque em **Sincronizar agora**.

Depois disso, o app busca as novidades sozinho sempre que é aberto (no máximo a cada 4 horas). Basta configurar **em um celular só**: com a conta compartilhada ligada, os lançamentos aparecem para os dois. Se os dois configurarem, nada é duplicado.

**Bom saber**
- O MeuPluggy atualiza os dados dos bancos por conta própria, normalmente uma vez por dia. Um gasto de agora pode demorar algumas horas para aparecer.
- Lançamentos **pendentes** só são importados depois de compensados.
- A autorização do Open Finance vence (em geral em até 12 meses). Quando vencer, renove no MeuPluggy.
- Compras feitas no cartão entram uma a uma. Por isso o **pagamento da fatura** é ignorado: senão o mesmo gasto contaria duas vezes.
- Também existe o modo **Direto**, que guarda as credenciais no aparelho, sem Worker. Ele só funciona se o Pluggy aceitar chamadas do navegador. Se aparecer "o navegador bloqueou a conexão", use o Worker.

## Estrutura

| Arquivo | Função |
|---|---|
| `index.html` | Telas e formulário de lançamento |
| `styles.css` | Visual preto e branco, menu lateral e barra inferior no estilo Instagram |
| `app.js` | Lógica, lançamento rápido, telas e sincronização |
| `assistant.js` | Assistente de IA: conversa, voz, ferramentas de correção e medição de custo |
| `game.js` | Gamificação: sequência, níveis, conquistas, desafio semanal, nota de saúde financeira |
| `openfinance.js` | Importação dos bancos via Pluggy |
| `openfinance-worker/` | Intermediário (Cloudflare Worker) que guarda a chave do Pluggy |
| `sw.js` | Funcionamento offline |
| `manifest.webmanifest`, `icon*` | Instalação como app |

## Ideias para próximas versões

- Importar extrato OFX/CSV de bancos que não estejam no MeuPluggy.
- Registrar gastos por mensagem no WhatsApp ou Telegram com um bot.
- Lembretes de contas a vencer.
- Gerar APK com o Capacitor ou com a TWA (Bubblewrap) para publicar na Play Store.
