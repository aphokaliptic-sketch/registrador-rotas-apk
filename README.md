# Nosso Caixa: orçamento da família

App de finanças para o casal controlar os gastos **em uma conta só**. É um PWA: abre no navegador do celular e se instala como app no Android ("Adicionar à tela inicial"). Funciona sem internet.

## O que ele faz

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

## Estrutura

| Arquivo | Função |
|---|---|
| `index.html` | Telas e formulário de lançamento |
| `styles.css` | Visual (tema claro/escuro automático) |
| `app.js` | Lógica, lançamento rápido e sincronização |
| `sw.js` | Funcionamento offline |
| `manifest.webmanifest`, `icon*` | Instalação como app |

## Ideias para próximas versões

- Importar o extrato do banco (OFX/CSV) para não digitar tudo.
- Registrar gastos por mensagem no WhatsApp ou Telegram com um bot.
- Lembretes de contas a vencer.
- Gerar APK com o Capacitor ou com a TWA (Bubblewrap) para publicar na Play Store.
