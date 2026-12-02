import { Platform } from 'react-native';

export const colors = {
  background: '#F1F0E9',
  surface: '#FAF9F4',
  inset: '#E9E9E0',
  text: '#293830',
  muted: '#5E695F',
  border: '#DADDD1',
  primary: '#3D6552',
  primarySoft: '#E4ECDD',
  userBubble: '#E1EADA',
  disabled: '#D5DCCE',
  danger: '#A34337',
  dangerSoft: '#F3E6DF',
  onPrimary: '#FAFCF6',
  overlay: '#1B2622F2',
};

function fontFamily(name: string): string {
  return Platform.OS === 'web'
    ? `${name}, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif`
    : name;
}

export const fonts = {
  regular: fontFamily('Inter_400Regular'),
  medium: fontFamily('Inter_500Medium'),
  semibold: fontFamily('Inter_600SemiBold'),
  bold: fontFamily('Inter_700Bold'),
};
