import { SymbolView } from 'expo-symbols';
import type { ComponentProps } from 'react';
import type { ColorValue } from 'react-native';

type SymbolName = ComponentProps<typeof SymbolView>['name'];

/** One name per concept → SF Symbol on iOS, Material Symbol on Android. */
const ICONS = {
  home: { ios: 'house', android: 'home' },
  dreamer: { ios: 'moon.stars', android: 'nights_stay' },
  create: { ios: 'wand.and.stars', android: 'auto_awesome' },
  gallery: { ios: 'photo.on.rectangle', android: 'photo_library' },
  models: { ios: 'cpu', android: 'memory' },
  settings: { ios: 'gearshape', android: 'settings' },
  image: { ios: 'photo', android: 'image' },
  video: { ios: 'film', android: 'movie' },
  camera: { ios: 'camera', android: 'photo_camera' },
  qr: { ios: 'qrcode.viewfinder', android: 'qr_code_scanner' },
  heart: { ios: 'heart', android: 'favorite_border' },
  heartFill: { ios: 'heart.fill', android: 'favorite' },
  share: { ios: 'square.and.arrow.up', android: 'share' },
  save: { ios: 'square.and.arrow.down', android: 'download' },
  download: { ios: 'arrow.down.circle', android: 'download' },
  trash: { ios: 'trash', android: 'delete' },
  restore: { ios: 'arrow.uturn.backward', android: 'restore_from_trash' },
  close: { ios: 'xmark', android: 'close' },
  check: { ios: 'checkmark', android: 'check' },
  checkCircle: { ios: 'checkmark.circle.fill', android: 'check_circle' },
  circle: { ios: 'circle', android: 'radio_button_unchecked' },
  retry: { ios: 'arrow.clockwise', android: 'refresh' },
  stop: { ios: 'stop.fill', android: 'stop' },
  play: { ios: 'play.fill', android: 'play_arrow' },
  pause: { ios: 'pause.fill', android: 'pause' },
  chevron: { ios: 'chevron.forward', android: 'chevron_right' },
  chevronBack: { ios: 'chevron.backward', android: 'chevron_left' },
  send: { ios: 'arrow.up', android: 'arrow_upward' },
  bolt: { ios: 'bolt.fill', android: 'bolt' },
  warning: { ios: 'exclamationmark.triangle.fill', android: 'warning' },
  server: { ios: 'desktopcomputer', android: 'computer' },
  sparkles: { ios: 'sparkles', android: 'auto_awesome' },
  plus: { ios: 'plus', android: 'add' },
  search: { ios: 'magnifyingglass', android: 'search' },
  folder: { ios: 'folder', android: 'folder' },
  dice: { ios: 'dice', android: 'casino' },
  sliders: { ios: 'slider.horizontal.3', android: 'tune' },
  logs: { ios: 'doc.text', android: 'description' },
  phone: { ios: 'iphone', android: 'smartphone' },
  offline: { ios: 'wifi.slash', android: 'wifi_off' },
  copy: { ios: 'doc.on.doc', android: 'content_copy' },
  info: { ios: 'info.circle', android: 'info' },
  minus: { ios: 'minus', android: 'remove' },
  animate: { ios: 'play.rectangle.on.rectangle', android: 'animation' },
  reimagine: { ios: 'paintbrush', android: 'brush' },
  fix: { ios: 'bandage', android: 'healing' },
  extend: { ios: 'forward.end', android: 'fast_forward' },
  clothes: { ios: 'tshirt', android: 'checkroom' },
  hanger: { ios: 'hanger', android: 'dry_cleaning' },
  expandImage: { ios: 'arrow.up.left.and.arrow.down.right', android: 'open_in_full' },
  person: { ios: 'person', android: 'person' },
  queue: { ios: 'list.bullet', android: 'list' },
  thermometer: { ios: 'thermometer.medium', android: 'thermostat' },
  photoAdd: { ios: 'photo.badge.plus', android: 'add_photo_alternate' },
  place: { ios: 'building.columns', android: 'location_city' },
} as const satisfies Record<string, SymbolName>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color: ColorValue }) {
  return <SymbolView name={ICONS[name]} size={size} tintColor={color} resizeMode="scaleAspectFit" />;
}
