import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';

import { ChatScreen } from './src/components/ChatScreen';
import { HistoryModal } from './src/components/HistoryModal';
import { SettingsModal } from './src/components/SettingsModal';
import { ProviderPicker } from './src/components/ProviderPicker';
import { useChat } from './src/hooks/useChat';
import { getChatScreenKey } from './src/lib/chat-drafts';
import { getProviderConfigView } from './src/lib/providers';
import { answerVersions } from './src/lib/chat-turns';
import { exaUsageCount } from './src/lib/exa-usage';
import { ThemeContext, useAppAppearance } from './src/theme';
import { palettes } from './src/lib/appearance';

if (Platform.OS !== 'web') {
  void SplashScreen.preventAutoHideAsync().catch(() => undefined);
}

export default function App() {
  const appearance = useAppAppearance();
  const colors = palettes[appearance.scheme];
  const chat = useChat();
  const exaUsed = chat.exaUsage ? exaUsageCount(chat.exaUsage) : null;
  const providerConfigs = useMemo(() => getProviderConfigView(chat.providers), [chat.providers]);
  const chatProfile = providerConfigs.profiles[chat.settings.provider];
  const { model: chatModel, baseUrl, relayWebSearch } = chat.settings;
  const chatConfig = useMemo(() => ({ ...chatProfile, model: chatModel, baseUrl, relayWebSearch }), [chatProfile, chatModel, baseUrl, relayWebSearch]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reopenChat, setReopenChat] = useState(0);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [reaskId, setReaskId] = useState<string>();
  const [target, setTarget] = useState<{ id: string; questionId?: string; messageIds?: string[] }>();
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold,
  });

  const ready = chat.ready && appearance.preference !== undefined && (fontsLoaded || Boolean(fontError));
  const draftKey = chat.history.activeId;
  const versions = useMemo(() => draftKey ? answerVersions(chat.history.conversations, draftKey) : new Map<string, string[]>(),
    [chat.history.conversations, draftKey]);

  async function openConversation(id: string | null, messageIds?: string[], questionId?: string) {
    if (id !== draftKey && !await chat.selectConversation(id)) return;
    setTarget(id && (messageIds || questionId) ? { id, messageIds, questionId } : undefined);
    if (id !== null) setReopenChat((previous) => previous + 1);
  }

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics} style={[styles.root, { backgroundColor: colors.background }]}>
      <StatusBar style={appearance.scheme === 'dark' ? 'light' : 'dark'} />
      <ThemeContext.Provider value={appearance.scheme}>
      {ready ? <View style={styles.root} onLayout={hideSplashScreen}>
        <ChatScreen
          key={getChatScreenKey(draftKey)}
          draft={chat.drafts.get(draftKey)}
          onDraftChange={(draft) => chat.changeDraft(draftKey, draft)}
          conversation={chat.conversation}
          configured={chat.configured}
          model={chat.settings.model}
          keyLabel={chat.keyLabel}
          selectedKeyMissing={chat.selectedKeyMissing}
          provider={chat.settings.provider}
          settings={chatConfig}
          exa={chat.exa.apiKey ? { used: exaUsed, limit: chat.exa.monthlyLimit } : undefined}
          exaProgress={chat.exaProgress?.conversationId === chat.conversation?.id ? chat.exaProgress : undefined}
          reopenChat={reopenChat}
          searchPreference={chat.searchPreference}
          searchChannel={chat.searchChannel}
          retryChannel={chat.retryChannel}
          searchSource={chat.searchSource}
          providers={providerConfigs}
          keyId={chat.keyId}
          activeReply={chat.activeReply}
          versions={versions}
          initialQuestionId={target?.id === draftKey ? target.questionId : undefined}
          matches={target?.id === draftKey ? target.messageIds : undefined}
          onCloseMatches={() => setTarget(undefined)}
          onVersion={(id, questionId) => openConversation(id, undefined, questionId)}
          onReask={chat.reask}
          onVerify={chat.verify}
          busy={chat.busy}
          retainedReplyId={chat.retainedReplyId}
          canReuseSearchEvidence={chat.canReuseSearchEvidence}
          error={chat.error}
          onSettings={() => setSettingsOpen(true)}
          onModels={(questionId) => { setReaskId(questionId); setModelsOpen(true); }}
          onHistory={() => setHistoryOpen(true)}
          onNewChat={() => openConversation(null)}
          hasNewDraft={chat.drafts.has(null)}
          onDismissError={chat.dismissError}
          onSearchPreferenceChange={chat.changeSearchPreference}
          onSend={chat.send}
          onStop={chat.stop}
          onRetry={chat.retry}
        />
        <SettingsModal
          visible={settingsOpen}
          appearance={appearance}
          providers={providerConfigs}
          conversationProvider={chat.settings.provider}
          busy={chat.busy}
          secureStorageReady={chat.secureStorageReady}
          exaUsed={exaUsed}
          onSave={chat.saveProvider}
          onStoreKey={chat.storeProviderKey}
          onRenameKey={chat.changeProviderKeyLabel}
          onActivateKey={chat.activateProviderKey}
          onDeleteKey={chat.deleteProviderKey}
          onTestConnection={chat.testProviderConnection}
          onGetModels={chat.getProviderModels}
          onClose={() => setSettingsOpen(false)}
        />
        <ProviderPicker
          visible={modelsOpen}
          providers={providerConfigs}
          activeModel={{ provider: chat.settings.provider, model: chat.settings.model, keyId: chat.keyId }}
          busy={chat.busy}
          reanswer={Boolean(reaskId)}
          onGetChatModels={chat.getChatModels}
          onFavorite={chat.favoriteModel}
          onActivate={reaskId ? (selection) => chat.reask({ questionId: reaskId }, selection) : chat.activateModel}
          onClose={() => setModelsOpen(false)}
          onSettings={() => { setModelsOpen(false); setSettingsOpen(true); }}
        />
        <HistoryModal
          visible={historyOpen}
          busy={chat.busy}
          history={chat.history}
          drafts={chat.drafts}
          onSelect={openConversation}
          onDelete={chat.deleteConversations}
          onSearchMessages={chat.searchHistory}
          onRename={chat.renameConversation}
          onExport={chat.exportBackup}
          onImport={chat.importBackup}
          onClose={() => setHistoryOpen(false)}
        />
      </View> : Platform.OS === 'web' ? (
        <View style={styles.loading}><ActivityIndicator size="large" color={colors.primary} /></View>
      ) : null}
      </ThemeContext.Provider>
    </SafeAreaProvider>
  );
}

function hideSplashScreen() {
  if (Platform.OS !== 'web') void SplashScreen.hideAsync().catch(() => undefined);
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
