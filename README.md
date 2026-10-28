# FotoLeve — Reduzir Fotos

Primeiro MVP de um app utilitário Android: seleciona uma foto, tenta reduzi-la para um limite em KB/MB, compara o tamanho e abre o menu nativo para salvar ou compartilhar.

## O que está pronto no código

- Interface em português, desenhada para uso simples.
- Seleção de foto pela galeria do sistema.
- Alvos de 100 KB, 200 KB, 500 KB e 1 MB.
- Tentativas graduais de qualidade JPEG e redução de resolução para se aproximar do limite.
- Comparação do tamanho original e final.
- Exportação via menu nativo de compartilhamento.
- O processamento acontece localmente; não há servidor nem conta.
- Configuração Android direcionada ao API 36, conforme a exigência atual do Google Play para novos apps.

## Limitações conhecidas do MVP

- A imagem exportada será JPEG. Fotos com transparência não preservam canal alfa.
- A redução de tamanho é uma melhor tentativa: dependendo da imagem, o limite pode não ser alcançável sem qualidade muito baixa.
- A exportação usa o menu de compartilhamento do Android para que o usuário escolha o destino.
- Ainda não integra AdMob nem Google Play Billing. Isso precisa ser configurado com os IDs reais das contas do desenvolvedor antes da monetização/publicação. Não publique com IDs de anúncios de teste.
- O app ainda precisa ser instalado e testado em aparelhos Android reais (incluindo imagens grandes, permissões, compartilhamento e rotação) antes de enviar à Play Store.

## Requisitos

- Node.js 22.13+ (recomendado Node 22 LTS)
- Conta Expo/EAS para builds na nuvem (opcional, mas facilita gerar o AAB)

## Instalação local

```bash
npm install
npx expo install --fix
npx expo-doctor
npx expo start
```

Para testar em um dispositivo, selecione o projeto no Expo Go. Para builds nativos de produção, use EAS Build; o caminho de processamento de imagens precisa ser validado em um build nativo além do Expo Go.

## Build Android para testar (APK)

Instale/entre no EAS CLI:

```bash
npx eas-cli login
npx eas-cli build --platform android --profile preview
```

## Build AAB para Google Play

Antes de publicar:

1. Troque o nome, pacote e ícone se decidir usar outra marca.
2. Integre AdMob com o App ID e os IDs de unidade reais do seu próprio AdMob, usando anúncios de teste enquanto desenvolve.
3. Configure consentimento e divulgações de privacidade adequados ao SDK de anúncios utilizado.
4. Crie uma política de privacidade pública e preencha Data safety e declarações do Play Console de forma fiel ao comportamento real do app.
5. Instale e teste em aparelho real, gere screenshots e uma descrição original.

Depois:

```bash
npx eas-cli build --platform android --profile production
```

O perfil `production` está configurado para gerar Android App Bundle (`.aab`).

## Próxima etapa recomendada

1. Fazer build de teste e validar seleção/compressão/exportação em Android real.
2. Integrar AdMob com IDs próprios (banner discreto e/ou rewarded voluntário, sem anúncios após cada toque).
3. Medir retenção e uso com um grupo pequeno antes de pagar por divulgação.
# fotoleve
