import React, { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { spacing } from '../../constants/theme';
import { haptic } from '../../constants/haptics';
import { Banner, Button, SectionHeader, TextField } from '../../components/ui';
import { Caption, Card, SettingsPage } from '../../components/settings/SettingsParts';
import {
  clearJetsonConfig,
  hasJetsonToken,
  jetsonStatusUrl,
  saveJetsonConfig,
  testJetsonConnection,
  useJetsonConfigured,
  useJetsonEndpoint,
} from '../../utils/jetson';

interface StatusNotice {
  tone: 'success' | 'danger' | 'info';
  title: string;
}

export default function JetsonSettings() {
  const savedEndpoint = useJetsonEndpoint();
  const configured = useJetsonConfigured();
  const [endpointDraft, setEndpointDraft] = useState(savedEndpoint);
  const [tokenDraft, setTokenDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<StatusNotice | null>(null);
  const tokenSaved = configured || hasJetsonToken();

  const handleSave = async () => {
    haptic('commit');
    setBusy(true);
    setNotice(null);
    const res = await saveJetsonConfig(endpointDraft, tokenDraft);
    setBusy(false);
    if (!res.ok) {
      haptic('fail');
      setNotice({ tone: 'danger', title: res.error });
      return;
    }
    setEndpointDraft(res.endpoint);
    setTokenDraft('');
    haptic('done');
    setNotice({ tone: 'success', title: 'Saved. Jetson button is now active in the browser.' });
  };

  const handleTest = async () => {
    haptic('select');
    setBusy(true);
    setNotice(null);
    const res = await testJetsonConnection(endpointDraft || savedEndpoint, tokenDraft);
    setBusy(false);
    if (!res.ok) {
      haptic('fail');
      setNotice({ tone: 'danger', title: res.error });
      return;
    }
    haptic('done');
    setNotice({ tone: 'success', title: res.detail });
  };

  const handleOpenStatus = () => {
    const url = jetsonStatusUrl();
    if (!url) return;
    haptic('select');
    void Linking.openURL(url);
  };

  const handleClear = async () => {
    haptic('warn');
    setBusy(true);
    await clearJetsonConfig();
    setEndpointDraft('');
    setTokenDraft('');
    setBusy(false);
    setNotice({ tone: 'info', title: 'Jetson configuration cleared.' });
  };

  return (
    <SettingsPage title="Jetson server">
      <Stack.Screen options={{ headerShown: false }} />
      <Caption>
        Send detected files and HLS/DASH streams directly from the built-in browser to your remote download-agent over LAN or Tailscale.
      </Caption>

      <View style={styles.section}>
        <SectionHeader title="Connection" />
        <Card>
          <View style={styles.fields}>
            <TextField
              onSurface
              label="Server endpoint"
              value={endpointDraft}
              onChangeText={setEndpointDraft}
              placeholder="http://100.x.x.x:8787"
              help="Plain http:// is restricted to LAN, local, and Tailscale hosts."
              mono
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              editable={!busy}
            />
            <TextField
              onSurface
              label="API token"
              value={tokenDraft}
              onChangeText={setTokenDraft}
              placeholder={tokenSaved ? 'Token saved (leave blank to keep)' : 'Paste AGENT_API_TOKEN'}
              help="Stored encrypted in Android Keystore."
              mono
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
            />
            <View style={styles.row}>
              <Button label="Save" onPress={() => void handleSave()} loading={busy} disabled={busy} />
              <Button label="Test" variant="secondary" onPress={() => void handleTest()} disabled={busy} />
              {configured ? (
                <Button label="Clear" variant="ghost" onPress={() => void handleClear()} disabled={busy} />
              ) : null}
            </View>
          </View>
        </Card>
      </View>

      {notice ? <Banner tone={notice.tone} title={notice.title} /> : null}

      {configured ? (
        <View style={styles.section}>
          <SectionHeader title="Monitor" />
          <Card>
            <View style={styles.fields}>
              <Button label="Open status page" icon="cloud" variant="secondary" fullWidth onPress={handleOpenStatus} />
            </View>
          </Card>
        </View>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  fields: { padding: spacing.md, gap: spacing.md },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});

export { ErrorBoundary } from '../../components/ErrorScreen';
