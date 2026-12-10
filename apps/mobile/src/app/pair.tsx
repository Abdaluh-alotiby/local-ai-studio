import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { normalizePairingCode, normalizeServerUrl, parsePairingUri, type PairingPayload } from '@las/core';
import { ApiError } from '@las/api-client';

import { Icon } from '@/components/Icon';
import { Banner, Button, Field, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { useSession } from '@/state/session';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

/** Rebuilds the URI form so a deep-link `d` param and a scanned QR go through the same validator. */
const fromParam = (d: string | undefined): PairingPayload | null => (d ? parsePairingUri(`localaistudio://pair?d=${d}`) : null);

export default function Pair() {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ d?: string }>();
  const pair = useSession((s) => s.pair);
  const authLost = useSession((s) => s.authLost);
  const knownServer = useSession((s) => s.server);
  const registerAccount = useSession((s) => s.registerAccount);
  const verifyAccount = useSession((s) => s.verifyAccount);
  const loginAccount = useSession((s) => s.loginAccount);
  const accountMode = useSession((s) => s.accountMode);
  const [permission, requestPermission] = useCameraPermissions();

  const [mode, setMode] = useState<'scan' | 'manual'>('scan');
  const [account, setAccount] = useState(accountMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [verify, setVerify] = useState(false);
  const [address, setAddress] = useState(knownServer?.active ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handled = useRef<string | null>(null);

  const showAccount = accountMode || account;

  const accountAction = async (action: 'register' | 'login' | 'verify' | 'resend') => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (action === 'resend') {
        await api.accountResend(email, password);
      } else if (action === 'register') {
        await registerAccount(address, email, password);
        setVerify(true);
      } else if (action === 'verify') {
        if (!await verifyAccount(email, otp)) {
          setError(t('pair.invalidOtp'));
          return;
        }
        await loginAccount(address, email, password);
      } else {
        await loginAccount(address, email, password);
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'email_unverified') setVerify(true);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const connect = async (payload: { code: string; urls: string[]; name?: string }) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const server = await pair({ code: normalizePairingCode(payload.code), urls: payload.urls, name: payload.name });
      haptics.success();
      toast(t('pair.paired', { name: server.name }), 'success');
      // The root layout's Stack.Protected guard swaps to the tabs once `paired` flips.
    } catch (e) {
      haptics.error();
      const codeName = (e as { code?: string }).code;
      if (codeName === 'unreachable') setError(t('pair.unreachable'));
      else if (e instanceof ApiError && e.code === 'invalid_code') setError(t('pair.badCode'));
      else setError(errorMessage(e));
      handled.current = null;
    } finally {
      setBusy(false);
    }
  };

  // Deep link: localaistudio://pair?d=…
  const deepLink = params.d ? fromParam(params.d) : null;
  const deepLinkInvalid = !!params.d && !deepLink;
  useEffect(() => {
    if (!params.d || !deepLink || handled.current === params.d) return;
    handled.current = params.d;
    void connect(deepLink);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.d]);
  const shownError = error ?? (deepLinkInvalid ? t('pair.invalidQr') : null);

  const onScan = ({ data }: BarcodeScanningResult) => {
    if (busy || handled.current === data) return;
    handled.current = data;
    const p = parsePairingUri(data);
    if (!p) { setError(t('pair.invalidQr')); return; }
    haptics.tap();
    void connect(p);
  };

  const submitManual = () => {
    const url = normalizeServerUrl(address);
    if (!url) { setError(t('pair.badAddress')); return; }
    if (normalizePairingCode(code).length < 6) { setError(t('pair.badCode')); return; }
    void connect({ code, urls: [url] });
  };

  const camera = () => {
    if (!permission) return <ActivityIndicator color={c.textSecondary} />;
    if (!permission.granted) {
      return (
        <View style={{ alignItems: 'center', gap: 12, padding: 24 }}>
          <Icon name="camera" size={36} color={c.textSecondary} />
          <Text variant="body" tone="secondary" style={{ textAlign: 'center' }}>{t('pair.cameraNeeded')}</Text>
          <Button compact title={t('pair.allowCamera')}
            onPress={() => (permission.canAskAgain ? void requestPermission() : void Linking.openSettings())} />
        </View>
      );
    }
    return (
      <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={busy ? undefined : onScan} />
    );
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24, paddingHorizontal: 20, gap: 20 }}
        keyboardShouldPersistTaps="handled">
        <View style={{ gap: 8 }}>
          <Text variant="display" accessibilityRole="header">{t('pair.title')}</Text>
          <Text variant="body" tone="secondary">{t('pair.subtitle')}</Text>
        </View>

        {authLost ? <Banner tone="warning" icon="warning" title={t('connection.authLost')} /> : null}
        {shownError ? <Banner tone="danger" icon="warning" title={shownError} /> : null}

        {showAccount ? (
          <View style={{ gap: 14 }}>
            <Field label={t('pair.address')} value={address} onChangeText={setAddress}
              autoCapitalize="none" autoCorrect={false} keyboardType="url" />
            <Field label={t('pair.accountEmail')} value={email} onChangeText={setEmail}
              autoCapitalize="none" autoCorrect={false} keyboardType="email-address" />
            <Field label={t('pair.accountPassword')} value={password} onChangeText={setPassword}
              secureTextEntry autoCapitalize="none" autoCorrect={false} />
            {verify ? <Field label={t('pair.accountCode')} value={otp} onChangeText={setOtp}
              keyboardType="number-pad" maxLength={6} textContentType="oneTimeCode" /> : null}
            {verify ? <>
              <Button title={t('pair.accountVerify')} loading={busy} disabled={otp.length !== 6}
                onPress={() => void accountAction('verify')} />
              <Button title={t('pair.accountResend')} variant="ghost" disabled={busy}
                onPress={() => void accountAction('resend')} />
            </> : <>
              <Button title={t('pair.accountLogin')} loading={busy} disabled={!address || !email || password.length < 8}
                onPress={() => void accountAction('login')} />
              <Button title={t('pair.accountRegister')} variant="ghost" disabled={!address || !email || password.length < 8}
                onPress={() => void accountAction('register')} />
            </>}
          </View>
        ) : mode === 'scan' ? (
          <View style={{ aspectRatio: 1, borderRadius: radii.lg, overflow: 'hidden', backgroundColor: c.surface,
            borderWidth: 1, borderColor: c.border, justifyContent: 'center' }}>
            {camera()}
            {busy ? (
              <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.55)', gap: 8 }}>
                <ActivityIndicator color="#fff" />
                <Text variant="label" style={{ color: '#fff' }}>{t('pair.connecting')}</Text>
              </View>
            ) : null}
          </View>
        ) : (
          <View style={{ gap: 14 }}>
            <Field label={t('pair.address')} placeholder={t('pair.addressHint')} value={address} onChangeText={setAddress}
              autoCapitalize="none" autoCorrect={false} keyboardType="url" textContentType="URL" returnKeyType="next" />
            <Field label={t('pair.code')} placeholder={t('pair.codeHint')} value={code} onChangeText={setCode}
              autoCapitalize="characters" autoCorrect={false} textContentType="oneTimeCode" maxLength={12}
              returnKeyType="go" onSubmitEditing={submitManual} />
            <Button title={busy ? t('pair.connecting') : t('pair.connect')} loading={busy} onPress={submitManual}
              disabled={!address.trim() || !code.trim()} />
          </View>
        )}

        {!showAccount ? <Button variant="ghost" icon={mode === 'scan' ? 'sliders' : 'qr'}
          title={mode === 'scan' ? t('pair.manual') : t('pair.useCamera')}
          onPress={() => { setError(null); handled.current = null; setMode(mode === 'scan' ? 'manual' : 'scan'); }} /> : null}
        {!accountMode ? <Button variant="ghost" title={showAccount ? t('pair.title') : t('pair.accountTitle')}
          onPress={() => setAccount(!account)} /> : null}

        <Text variant="caption" tone="tertiary" style={{ textAlign: 'center' }}>{t('pair.privacy')}</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
