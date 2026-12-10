import { Alert, Platform, type AlertButton } from 'react-native';

export function confirmAction(title: string, message: string | undefined, buttons: [AlertButton, AlertButton]): void {
  if (Platform.OS !== 'web') {
    Alert.alert(title, message, buttons);
    return;
  }
  if (window.confirm([title, message].filter(Boolean).join('\n\n'))) buttons[1].onPress?.();
}
