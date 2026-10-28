import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

const TARGETS = [
  { label: '100 KB', value: 100 * 1024 },
  { label: '200 KB', value: 200 * 1024 },
  { label: '500 KB', value: 500 * 1024 },
  { label: '1 MB', value: 1024 * 1024 },
];

const QUALITY_STEPS = [0.9, 0.82, 0.74, 0.66, 0.58, 0.5, 0.42, 0.34, 0.26, 0.18];
const SCALE_STEPS = [1, 0.85, 0.7, 0.55, 0.4, 0.3];

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Tamanho indisponível';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

async function safeDelete(uri) {
  if (!uri) return;
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    // Cache cleanup is best-effort; it must not interrupt image export.
  }
}

export default function App() {
  const [source, setSource] = useState(null);
  const [target, setTarget] = useState(TARGETS[0]);
  const [result, setResult] = useState(null);
  const [processing, setProcessing] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const reduction = useMemo(() => {
    if (!source?.size || !result?.size || source.size <= 0) return null;
    return Math.max(0, Math.round((1 - result.size / source.size) * 100));
  }, [source, result]);

  async function chooseImage() {
    try {
      const selection = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        quality: 1,
        exif: false,
      });

      if (selection.canceled || !selection.assets?.length) return;

      const asset = selection.assets[0];
      const info = await FileSystem.getInfoAsync(asset.uri, { size: true });
      const size = info.exists && typeof info.size === 'number' ? info.size : asset.fileSize || 0;

      if (result && result.uri !== source?.uri) await safeDelete(result.uri);
      setSource({
        uri: asset.uri,
        width: asset.width || 0,
        height: asset.height || 0,
        size,
        mimeType: asset.mimeType || 'image/jpeg',
        fileName: asset.fileName || 'foto',
      });
      setResult(null);
      setErrorMessage('');
    } catch (error) {
      Alert.alert('Não foi possível abrir a galeria', 'Tente escolher a foto novamente.');
    }
  }

  async function compressImage() {
    if (!source) {
      Alert.alert('Escolha uma foto', 'Selecione uma imagem antes de iniciar a redução.');
      return;
    }

    setProcessing(true);
    setErrorMessage('');
    setProgressText('Analisando a imagem…');

    let best = null;
    const generatedUris = [];

    try {
      if (source.size > 0 && source.size <= target.value) {
        setResult({
          uri: source.uri,
          size: source.size,
          width: source.width,
          height: source.height,
          mimeType: source.mimeType,
          alreadySmall: true,
        });
        setProgressText('');
        return;
      }

      // Alguns provedores de galeria não retornam width/height no asset.
      let originalWidth = source.width;
      let originalHeight = source.height;

      if (!originalWidth || !originalHeight) {
        const dimensions = await new Promise((resolve, reject) => {
          Image.getSize(
            source.uri,
            (width, height) => resolve({ width, height }),
            reject
          );
        });
        originalWidth = dimensions.width;
        originalHeight = dimensions.height;
      }

      if (!originalWidth || !originalHeight) {
        throw new Error('Não foi possível identificar as dimensões da foto.');
      }

      // Tenta primeiro preservar as dimensões e depois reduz a resolução gradualmente.
      const scaleSteps = [1, 0.85, 0.7, 0.55, 0.4, 0.3, 0.22, 0.16, 0.12];
      const qualitySteps = [0.85, 0.75, 0.65, 0.55, 0.45, 0.35, 0.25, 0.18];
      const originalMax = Math.max(originalWidth, originalHeight);
      const baseScale = Math.min(1, 2400 / originalMax);
      const scales = [...new Set(scaleSteps.map((value) => baseScale * value))];
      const totalAttempts = scales.length * qualitySteps.length;
      let attempt = 0;
      let winner = null;

      outer: for (const scale of scales) {
        const width = Math.max(1, Math.round(originalWidth * scale));
        const height = Math.max(1, Math.round(originalHeight * scale));
        const actions =
          width !== originalWidth || height !== originalHeight
            ? [{ resize: { width, height } }]
            : [];

        for (const quality of qualitySteps) {
          attempt += 1;
          setProgressText(
            `Otimizando foto… ${Math.round((attempt / totalAttempts) * 100)}%`
          );

          // manipulateAsync é compatível com expo-image-manipulator do SDK 57.
          const compressed = await ImageManipulator.manipulateAsync(
            source.uri,
            actions,
            {
              compress: quality,
              format: ImageManipulator.SaveFormat.JPEG,
            }
          );

          generatedUris.push(compressed.uri);
          const info = await FileSystem.getInfoAsync(compressed.uri, { size: true });
          const size = info.exists && typeof info.size === 'number' ? info.size : 0;

          if (!size) {
            await safeDelete(compressed.uri);
            continue;
          }

          const candidate = {
            uri: compressed.uri,
            size,
            width: compressed.width,
            height: compressed.height,
            mimeType: 'image/jpeg',
            quality,
            scale,
            alreadySmall: false,
          };

          if (!best || candidate.size < best.size) {
            if (best) await safeDelete(best.uri);
            best = candidate;
          } else {
            await safeDelete(candidate.uri);
          }

          if (size <= target.value) {
            winner = candidate;
            break outer;
          }
        }
      }

      const finalResult = winner || best;
      if (!finalResult) {
        throw new Error('Nenhuma versão comprimida foi gerada.');
      }

      // Remove arquivos temporários, preservando somente o resultado escolhido.
      for (const uri of generatedUris) {
        if (uri !== finalResult.uri) await safeDelete(uri);
      }

      setResult(finalResult);

      if (finalResult.size > target.value) {
        setErrorMessage(
          `Não foi possível atingir ${target.label}. A menor versão encontrada foi ${formatBytes(finalResult.size)}. Tente uma foto diferente ou um limite maior.`
        );
      } else if (source.size > 0 && finalResult.size >= source.size) {
        setErrorMessage(
          'A foto não ficou menor que o original. Confira o resultado antes de compartilhar.'
        );
      }
    } catch (error) {
      for (const uri of generatedUris) await safeDelete(uri);
      const message = error instanceof Error ? error.message : 'Erro desconhecido.';
      Alert.alert('Falha ao reduzir a foto', message);
    } finally {
      setProcessing(false);
      setProgressText('');
    }
  }

  async function exportImage() {
    if (!result?.uri) return;
    try {
      const available = await Sharing.isAvailableAsync();
      if (!available) {
        Alert.alert('Compartilhamento indisponível', 'Este dispositivo não oferece o menu de compartilhamento para arquivos.');
        return;
      }
      const mimeType = result.mimeType || 'image/jpeg';
      const shareOptions = {
        mimeType,
        dialogTitle: 'Salvar ou compartilhar foto reduzida',
      };
      if (mimeType === 'image/jpeg') shareOptions.UTI = 'public.jpeg';
      await Sharing.shareAsync(result.uri, shareOptions);
    } catch {
      Alert.alert('Não foi possível exportar', 'Tente compartilhar a foto novamente.');
    }
  }

  function chooseTarget(item) {
    if (target.value === item.value) return;
    setTarget(item);
    setResult(null);
    setErrorMessage('');
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" backgroundColor={COLORS.bg} />
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View style={styles.logoMark}>
            <Text style={styles.logoGlyph}>↓</Text>
          </View>
          <View style={styles.headerText}>
            <Text style={styles.brand}>FotoLeve</Text>
            <Text style={styles.tagline}>Fotos menores, sem complicação</Text>
          </View>
          <View style={styles.offlineBadge}>
            <View style={styles.offlineDot} />
            <Text style={styles.offlineText}>No celular</Text>
          </View>
        </View>

        <View style={styles.hero}>
          <View style={styles.eyebrow}><Text style={styles.eyebrowText}>FERRAMENTA GRATUITA</Text></View>
          <Text style={styles.heroTitle}>Sua foto. Menos KB. Mais fácil de enviar.</Text>
          <Text style={styles.heroBody}>Reduza o tamanho de uma imagem para enviar em formulários, sites e mensagens. O processamento acontece no seu aparelho.</Text>
          <View style={styles.privacyNote}>
            <Text style={styles.privacyIcon}>✓</Text>
            <Text style={styles.privacyText}>Suas fotos não são enviadas para um servidor.</Text>
          </View>
        </View>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>1. Escolha uma foto</Text>
          <Text style={styles.stepLabel}>ETAPA 1 DE 2</Text>
        </View>

        {source ? (
          <View style={styles.selectedCard}>
            <Image source={{ uri: source.uri }} style={styles.previewImage} resizeMode="cover" />
            <View style={styles.selectedInfo}>
              <Text numberOfLines={1} style={styles.selectedTitle}>{source.fileName || 'Foto selecionada'}</Text>
              <Text style={styles.selectedSub}>{formatBytes(source.size)} · {source.width} × {source.height}px</Text>
              <Pressable onPress={chooseImage} style={styles.textButton} accessibilityRole="button">
                <Text style={styles.textButtonLabel}>Trocar foto</Text>
              </Pressable>
            </View>
            <View style={styles.selectedCheck}><Text style={styles.checkMark}>✓</Text></View>
          </View>
        ) : (
          <Pressable onPress={chooseImage} style={({ pressed }) => [styles.pickCard, pressed && styles.pressed]} accessibilityRole="button">
            <View style={styles.pickIcon}><Text style={styles.pickGlyph}>＋</Text></View>
            <Text style={styles.pickTitle}>Selecionar imagem</Text>
            <Text style={styles.pickSub}>Escolha uma foto da galeria</Text>
            <View style={styles.pickFormats}><Text style={styles.pickFormatsText}>JPG · PNG · HEIC* </Text></View>
          </Pressable>
        )}

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>2. Escolha o tamanho máximo</Text>
          <Text style={styles.stepLabel}>ETAPA 2 DE 2</Text>
        </View>
        <View style={styles.targetRow}>
          {TARGETS.map((item) => {
            const active = target.value === item.value;
            return (
              <Pressable key={item.value} onPress={() => chooseTarget(item)} style={[styles.targetButton, active && styles.targetButtonActive]} accessibilityRole="button" accessibilityState={{ selected: active }}>
                <Text style={[styles.targetLabel, active && styles.targetLabelActive]}>{item.label}</Text>
                {item.value === 200 * 1024 ? <Text style={[styles.targetHint, active && styles.targetHintActive]}>Popular</Text> : null}
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.helperText}>Vamos tentar manter a melhor qualidade possível dentro do limite escolhido.</Text>

        <Pressable
          onPress={compressImage}
          disabled={!source || processing}
          style={({ pressed }) => [styles.primaryButton, (!source || processing) && styles.primaryButtonDisabled, pressed && source && !processing && styles.pressed]}
          accessibilityRole="button"
        >
          {processing ? <ActivityIndicator color={COLORS.white} /> : <Text style={styles.buttonIcon}>↘</Text>}
          <Text style={styles.primaryButtonText}>{processing ? 'Reduzindo foto…' : 'Reduzir minha foto'}</Text>
        </Pressable>
        {processing ? <Text style={styles.progressText}>{progressText}</Text> : null}

        {result ? (
          <View style={styles.resultCard}>
            <View style={styles.resultHeader}>
              <View style={styles.resultIcon}><Text style={styles.resultIconGlyph}>✓</Text></View>
              <View style={styles.resultHeaderText}>
                <Text style={styles.resultTitle}>Foto pronta para exportar</Text>
                <Text style={styles.resultSubtitle}>{result.width} × {result.height}px · {result.alreadySmall ? 'formato original' : 'JPEG'}</Text>
              </View>
            </View>
            <View style={styles.metricsRow}>
              <View style={styles.metricBox}>
                <Text style={styles.metricLabel}>Original</Text>
                <Text style={styles.metricValue}>{formatBytes(source?.size)}</Text>
              </View>
              <View style={styles.metricArrow}><Text style={styles.metricArrowText}>→</Text></View>
              <View style={[styles.metricBox, styles.metricBoxGreen]}>
                <Text style={styles.metricLabel}>Resultado</Text>
                <Text style={styles.metricValueGreen}>{formatBytes(result.size)}</Text>
              </View>
            </View>
            {reduction !== null && reduction > 0 ? <Text style={styles.savedText}>Arquivo reduzido em {reduction}%</Text> : null}
            {errorMessage ? <Text style={styles.warningText}>{errorMessage}</Text> : null}
            <Pressable onPress={exportImage} style={({ pressed }) => [styles.exportButton, pressed && styles.pressed]} accessibilityRole="button">
              <Text style={styles.exportGlyph}>↗</Text>
              <Text style={styles.exportButtonText}>Salvar ou compartilhar</Text>
            </Pressable>
            <Text style={styles.exportHint}>O menu do Android permite escolher onde enviar ou salvar a imagem.</Text>
          </View>
        ) : null}

        <View style={styles.footerCard}>
          <Text style={styles.footerTitle}>Simples por escolha</Text>
          <Text style={styles.footerBody}>Sem cadastro, sem conta e sem upload. Escolha, reduza e exporte.</Text>
        </View>
        <Text style={styles.footerFine}>FotoLeve · Versão inicial 1.0.0</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const COLORS = {
  bg: '#F4F7F3',
  white: '#FFFFFF',
  ink: '#183D3A',
  muted: '#73817A',
  line: '#DDE6DE',
  green: '#1D6B57',
  greenDark: '#164E4A',
  mint: '#E5F4E9',
  lime: '#D7F27A',
  soft: '#EEF3ED',
  warning: '#8B5D16',
  warningBg: '#FFF3D6',
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.bg },
  scrollContent: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 28, maxWidth: 620, width: '100%', alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 22 },
  logoMark: { width: 44, height: 44, borderRadius: 15, backgroundColor: COLORS.greenDark, alignItems: 'center', justifyContent: 'center', marginRight: 11 },
  logoGlyph: { color: COLORS.lime, fontSize: 30, lineHeight: 34, fontWeight: '800' },
  headerText: { flex: 1 },
  brand: { color: COLORS.ink, fontSize: 19, fontWeight: '800', letterSpacing: -0.4 },
  tagline: { color: COLORS.muted, fontSize: 11, marginTop: 2 },
  offlineBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.white, paddingHorizontal: 9, paddingVertical: 7, borderRadius: 20, borderWidth: 1, borderColor: COLORS.line },
  offlineDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#48A574', marginRight: 5 },
  offlineText: { color: COLORS.green, fontSize: 10, fontWeight: '700' },
  hero: { backgroundColor: COLORS.greenDark, borderRadius: 26, padding: 22, marginBottom: 25, overflow: 'hidden' },
  eyebrow: { alignSelf: 'flex-start', backgroundColor: 'rgba(215,242,122,0.16)', borderRadius: 7, paddingHorizontal: 9, paddingVertical: 6, marginBottom: 13 },
  eyebrowText: { color: COLORS.lime, fontSize: 9, letterSpacing: 1.2, fontWeight: '800' },
  heroTitle: { color: COLORS.white, fontSize: 27, lineHeight: 32, fontWeight: '800', letterSpacing: -0.8, marginBottom: 10 },
  heroBody: { color: '#D6E7DF', fontSize: 13, lineHeight: 20 },
  privacyNote: { flexDirection: 'row', alignItems: 'center', marginTop: 17, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.17)', paddingTop: 14 },
  privacyIcon: { color: COLORS.lime, fontWeight: '900', fontSize: 14, marginRight: 8 },
  privacyText: { color: '#E7F1EB', fontSize: 11, flex: 1 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 11, marginTop: 1 },
  sectionTitle: { color: COLORS.ink, fontSize: 15, fontWeight: '800', letterSpacing: -0.2, flex: 1 },
  stepLabel: { color: '#8B9990', fontSize: 8, fontWeight: '800', letterSpacing: 0.7, marginLeft: 7 },
  pickCard: { minHeight: 178, backgroundColor: COLORS.white, borderColor: '#C7D8CD', borderWidth: 1.3, borderStyle: 'dashed', borderRadius: 20, alignItems: 'center', justifyContent: 'center', padding: 20, marginBottom: 24 },
  pickIcon: { width: 46, height: 46, borderRadius: 16, backgroundColor: COLORS.mint, justifyContent: 'center', alignItems: 'center', marginBottom: 10 },
  pickGlyph: { fontSize: 29, lineHeight: 32, color: COLORS.green, fontWeight: '400' },
  pickTitle: { fontSize: 14, color: COLORS.ink, fontWeight: '800' },
  pickSub: { fontSize: 11, color: COLORS.muted, marginTop: 5 },
  pickFormats: { backgroundColor: COLORS.soft, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, marginTop: 11 },
  pickFormatsText: { color: '#77867C', fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },
  selectedCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.line, borderRadius: 18, padding: 11, marginBottom: 24 },
  previewImage: { width: 67, height: 67, borderRadius: 12, backgroundColor: COLORS.soft },
  selectedInfo: { flex: 1, marginLeft: 12 },
  selectedTitle: { color: COLORS.ink, fontSize: 12, fontWeight: '800', maxWidth: 195 },
  selectedSub: { color: COLORS.muted, fontSize: 10, marginTop: 5 },
  textButton: { alignSelf: 'flex-start', marginTop: 7 },
  textButtonLabel: { color: COLORS.green, fontSize: 11, fontWeight: '800' },
  selectedCheck: { width: 24, height: 24, borderRadius: 12, backgroundColor: COLORS.mint, justifyContent: 'center', alignItems: 'center', marginLeft: 7 },
  checkMark: { color: COLORS.green, fontSize: 13, fontWeight: '900' },
  targetRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  targetButton: { flex: 1, borderRadius: 13, paddingVertical: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.line, minHeight: 58 },
  targetButtonActive: { borderColor: COLORS.green, backgroundColor: COLORS.mint, borderWidth: 1.5 },
  targetLabel: { color: COLORS.ink, fontSize: 12, fontWeight: '800' },
  targetLabelActive: { color: COLORS.greenDark },
  targetHint: { color: '#89958C', fontSize: 8, marginTop: 3 },
  targetHintActive: { color: COLORS.green, fontWeight: '700' },
  helperText: { color: COLORS.muted, fontSize: 10, lineHeight: 15, marginBottom: 18 },
  primaryButton: { backgroundColor: COLORS.green, borderRadius: 15, paddingHorizontal: 18, paddingVertical: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 54, shadowColor: '#164E4A', shadowOpacity: 0.15, shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 2 },
  primaryButtonDisabled: { opacity: 0.45, shadowOpacity: 0, elevation: 0 },
  primaryButtonText: { color: COLORS.white, fontSize: 14, fontWeight: '800' },
  buttonIcon: { color: COLORS.lime, fontSize: 22, lineHeight: 22, fontWeight: '800' },
  pressed: { opacity: 0.8 },
  progressText: { color: COLORS.green, fontSize: 11, fontWeight: '700', textAlign: 'center', marginTop: 10 },
  resultCard: { backgroundColor: COLORS.white, borderRadius: 22, borderWidth: 1, borderColor: COLORS.line, padding: 16, marginTop: 21 },
  resultHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 16 },
  resultIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: COLORS.mint, alignItems: 'center', justifyContent: 'center', marginRight: 11 },
  resultIconGlyph: { color: COLORS.green, fontWeight: '900', fontSize: 20 },
  resultHeaderText: { flex: 1 },
  resultTitle: { color: COLORS.ink, fontSize: 14, fontWeight: '800' },
  resultSubtitle: { color: COLORS.muted, fontSize: 10, marginTop: 4 },
  metricsRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  metricBox: { flex: 1, backgroundColor: COLORS.soft, borderRadius: 13, padding: 12 },
  metricBoxGreen: { backgroundColor: COLORS.mint },
  metricLabel: { color: COLORS.muted, fontSize: 10, marginBottom: 5 },
  metricValue: { color: COLORS.ink, fontSize: 16, fontWeight: '800' },
  metricValueGreen: { color: COLORS.greenDark, fontSize: 16, fontWeight: '800' },
  metricArrow: { width: 33, alignItems: 'center' },
  metricArrowText: { color: '#98A69B', fontSize: 20 },
  savedText: { color: COLORS.green, fontSize: 11, fontWeight: '800', textAlign: 'center', marginBottom: 11 },
  warningText: { backgroundColor: COLORS.warningBg, borderRadius: 9, padding: 9, color: COLORS.warning, fontSize: 10, lineHeight: 15, marginBottom: 12 },
  exportButton: { backgroundColor: COLORS.greenDark, borderRadius: 13, paddingVertical: 14, paddingHorizontal: 14, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 9 },
  exportGlyph: { color: COLORS.lime, fontSize: 19, fontWeight: '800' },
  exportButtonText: { color: COLORS.white, fontSize: 12, fontWeight: '800' },
  exportHint: { color: COLORS.muted, fontSize: 9, lineHeight: 14, marginTop: 9, textAlign: 'center' },
  footerCard: { borderRadius: 17, backgroundColor: '#E8EEE7', padding: 15, marginTop: 22 },
  footerTitle: { color: COLORS.ink, fontSize: 12, fontWeight: '800', marginBottom: 5 },
  footerBody: { color: COLORS.muted, fontSize: 10, lineHeight: 15 },
  footerFine: { color: '#98A49C', fontSize: 9, textAlign: 'center', marginTop: 15 },
});