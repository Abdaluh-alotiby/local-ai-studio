import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

/** Desktop strings. English is the source; Arabic mirrors every key (checked by tests/i18n.test.ts). */
export const en = {
  common: {
    cancel: 'Cancel', retry: 'Try again', delete: 'Delete', save: 'Save', close: 'Close', ok: 'OK', loading: 'Loading…',
    refresh: 'Refresh', copy: 'Copy', copied: 'Copied', none: 'None', remove: 'Remove', on: 'On', off: 'Off',
    selected: '{{count}} selected', clear: 'Clear', confirm: 'Confirm', back: 'Back',
  },
  nav: {
    create: 'Create', gallery: 'Gallery', queue: 'Queue', models: 'Models', devices: 'Devices', server: 'Server',
    settings: 'Settings',
  },
  conn: {
    connected: 'Connected', connecting: 'Connecting…', disconnected: 'Not connected', unpaired: 'Not paired',
    error: 'Connection problem', local: 'This PC', remote: 'Remote PC',
    title: 'Connect to your studio', subtitle: 'Local AI Studio runs on a PC with an NVIDIA GPU. Nothing leaves your network.',
    useLocal: 'Use the studio on this PC', useLocalHint: 'Signs in automatically through a secret only your Windows account can read.',
    remoteTitle: 'Connect to another PC', address: 'PC address', addressHint: 'http://192.168.1.20:8420',
    code: 'Pairing code', codeHint: 'ABCD-2345', pair: 'Connect', pairing: 'Connecting…',
    codeHelp: 'On that PC: open Devices → Pair a device in its desktop app, or run .\\scripts\\pair.ps1.',
    badAddress: 'Enter an address like http://192.168.1.20:8420', badCode: 'Enter the 8-character code',
    serverStopped: 'The studio server on this PC is not running.', startServer: 'Start the server',
    notFound: "Couldn't find the Local AI Studio folder on this PC.", chooseFolder: 'Choose folder…',
  },
  backend: {
    not_found: 'Folder not set', stopped: 'Stopped', starting: 'Starting…', running: 'Running', stopping: 'Stopping…',
    crashed: 'Stopped responding', remote: 'Remote',
  },
  telemetry: {
    title: 'GPU', vram: 'VRAM', ram: 'RAM', load: 'Load', temp: 'Temp', power: 'Power', queue: 'Queue',
    queueState: '{{running}} running · {{queued}} waiting', paused: 'Paused', worker: 'Worker', offline: 'Offline',
    tight: 'GPU memory is nearly full. Video previews are paused so the app never competes with generation.',
    tightAction: 'Turn off hardware acceleration',
  },
  create: {
    image: 'Image', video: 'Video', model: 'Model', prompt: 'Prompt', promptImage: 'Describe the image…',
    promptVideo: 'Describe what moves and how…', promptOptional: 'Optional: describe the change…',
    negative: 'Avoid', negativeHint: 'Things to leave out', input: 'Starting image',
    drop: 'Drop an image here, or', browse: 'choose a file', fromGallery: 'or drag one from the Gallery',
    removeImage: 'Remove image', uploading: 'Uploading…', aspect: 'Aspect ratio', matchImage: 'Match image',
    quality: 'Quality', duration: 'Duration', resolution: 'Resolution', motion: 'Camera motion',
    motionHint: 'Added to the prompt as guidance. The installed models have no dedicated camera control.',
    count: 'Images', seed: 'Seed', random: 'Random', fixed: 'Fixed', advanced: 'Advanced', steps: 'Steps',
    cfg: 'Guidance', denoise: 'Change strength', generate: 'Generate', submitting: 'Sending…',
    shortcut: 'Ctrl+Enter', noModels: 'No {{kind}} models installed yet.', openModels: 'Open Models',
    needsImage: 'This model needs a starting image.', textToVideo: 'No image: the video starts from your prompt.',
    imageToImage: 'With an image: reimagines it using your prompt.',
    framesInfo: '{{frames}} frames · {{seconds}} s · {{fps}} fps', sizeInfo: '{{width}} × {{height}}',
    aboveNative: 'Above native', tooLong: 'Too long for this model', fixErrors: 'Check the highlighted settings',
    queued: 'Added to the queue', live: 'Live', noJob: 'Your generation appears here', noJobHint: 'Previews stream in while it samples. Esc cancels.',
    unsupportedFile: 'Use a PNG, JPEG or WebP image up to 40 MB.',
    mask: 'Mask editing (inpaint/outpaint) needs an inpainting model, and none is installed. Reimagine uses image-to-image instead.',
    errors: {
      required: 'Required', too_small: 'Too low', too_large: 'Too high', not_multiple: 'Use a supported value',
      frames_rule: 'Unsupported length', not_an_integer: 'Whole numbers only', not_a_number: 'Enter a number',
      invalid_seed: 'Seed must be a whole number ≥ 0', too_long: 'Too long (4000 characters max)',
      unsupported: 'Not supported by this model',
    },
    presets: { draft: 'Draft', balanced: 'Balanced', high: 'High', ultra: 'Ultra' },
    moves: {
      static: 'Static', zoom_in: 'Zoom in', zoom_out: 'Zoom out', pan_left: 'Pan left', pan_right: 'Pan right',
      tilt_up: 'Tilt up', tilt_down: 'Tilt down', orbit: 'Orbit', dolly_in: 'Dolly in', dolly_out: 'Dolly out',
      handheld: 'Handheld', slow_motion: 'Slow motion', tracking: 'Tracking',
    },
  },
  job: {
    stages: {
      queued: 'Waiting in queue', preparing: 'Preparing', loading_model: 'Loading model', encoding: 'Reading prompt',
      generating: 'Generating', decoding: 'Decoding', post_processing: 'Finishing', saving: 'Saving',
      completed: 'Done', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted',
    },
    step: 'Step {{step}} of {{total}}', pass: 'pass {{index}}/{{count}}', remaining: '≈ {{time}} of sampling left',
    position: '#{{position}} in queue', cancel: 'Cancel', retry: 'Try again', reuse: 'Use these settings',
    open: 'Open result', cancelConfirm: 'Stop this generation?', stop: 'Stop generation',
    paused: 'Queue paused', pausedHint: 'Nothing starts until you resume the queue.', resume: 'Resume queue',
    errors: {
      out_of_memory: 'The GPU ran out of memory. Try a lower quality or shorter duration, or close other GPU apps.',
      gpu_stalled: 'The GPU stopped making progress, usually because another app took its memory.',
      provider_unavailable: 'The inference engine was not available. It restarts on its own; try again in a moment.',
      interrupted: 'The PC restarted while this job was running.', unknown: 'Something went wrong on the PC.',
    },
    filters: { all: 'All', active: 'Active', completed: 'Done', failed: 'Failed' },
    empty: 'No generations yet', active: 'Active', history: 'History',
  },
  gallery: {
    all: 'All', images: 'Images', videos: 'Videos', favorites: 'Favorites', uploads: 'Uploads', search: 'Search prompts',
    empty: 'Nothing here yet', emptyHint: 'Your creations show up here.', compare: 'Compare', compareHint: 'Select 2–4 items',
    slider: 'A/B slider', grid: 'Side by side', deleteConfirm: 'Delete {{count}} item(s)?',
    deleteHint: 'Items move to the trash folder on the PC.', deleted: 'Deleted {{count}} item(s)', loadMore: 'Load more',
    dragHint: 'Drag a tile to Explorer or another app to copy the file.', openFolder: 'Open outputs folder',
  },
  media: {
    prompt: 'Prompt', model: 'Model', size: 'Size', duration: 'Length', seed: 'Seed', created: 'Created', file: 'File',
    saveAs: 'Save as…', saved: 'Saved', favorite: 'Favorite', unfavorite: 'Unfavorite', delete: 'Delete',
    deleteConfirm: 'Delete this item?', animate: 'Animate', reimagine: 'Reimagine', regenerate: 'Regenerate',
    copyPrompt: 'Copy prompt', keys: '← → browse · F favorite · Esc close', play: 'Play video',
  },
  models: {
    installed: 'Installed', available: 'Available', resident: 'In memory', default: 'Default', setDefault: 'Make default',
    load: 'Load now', unload: 'Unload', download: 'Download', downloadTitle: 'Download {{name}}?',
    downloadBody: '{{size}} will be downloaded to this PC from Hugging Face. License: {{license}}.',
    downloading: 'Downloading', queuedDl: 'Waiting', paused: 'Paused', pause: 'Pause', resume: 'Resume',
    cancelDl: 'Cancel download', remove: 'Remove files', removeConfirm: 'Remove {{name}} from this PC? You can download it again later.',
    failed: 'Download failed', image: 'Image models', video: 'Video models', storage: 'Storage',
    free: '{{free}} GB free of {{total}} GB', license: 'License', loadQueued: 'Loading queued', unloaded: 'Model memory released',
    tasks: { text_to_image: 'Text to image', image_to_image: 'Image to image', image_to_video: 'Image to video', text_to_video: 'Text to video' },
  },
  devices: {
    pairTitle: 'Pair a device', pairHint: 'Scan this with the Local AI Studio app on your phone, or type the code. Single use.',
    newCode: 'Make a pairing code', expires: 'Expires in {{time}}', expired: 'Expired', addresses: 'Addresses',
    localOnly: 'Pairing codes can only be made on the studio PC itself.', list: 'Paired devices', thisDevice: 'This app',
    revoke: 'Sign out', revokeConfirm: 'Sign {{name}} out of this PC? It will need a new code to reconnect.',
    revoked: 'Signed out', lastSeen: 'Last seen {{time}}',
  },
  server: {
    process: 'Studio server', folder: 'Folder', start: 'Start', stop: 'Stop', restart: 'Restart', openLogs: 'Open logs folder',
    chooseFolder: 'Choose folder…', remoteNote: 'Connected to a remote PC. Start and stop it on that PC.',
    queue: 'Queue', pause: 'Pause queue', resume: 'Resume queue', unload: 'Free GPU memory now',
    unloadRequested: 'GPU memory will be freed', idleUnload: 'Free GPU memory when idle', never: 'Never',
    minutes: '{{count}} min', engine: 'Inference engine', worker: 'Worker', up: 'Running', down: 'Not running',
    restarts: '{{count}} restarts', logs: 'Logs', logSources: { worker: 'Worker', gateway: 'Gateway', comfyui: 'Inference engine' },
    noLogs: 'No log lines yet.', stopConfirm: 'Stop the studio server? Running jobs are interrupted and resume as failed.',
  },
  settings: {
    appearance: 'Appearance', theme: 'Theme', system: 'System', dark: 'Dark', light: 'Light', language: 'Language',
    english: 'English', arabic: 'العربية', behaviour: 'Behaviour', notifications: 'Notify when a generation finishes',
    startOnLaunch: 'Start the studio server when the app opens', closeToTray: 'Keep running in the tray when the window closes',
    gpu: 'GPU', hwAccel: 'Hardware acceleration',
    hwAccelHint: 'Chromium uses some GPU memory to draw this window and decode video. Turn it off to leave all VRAM to generation (videos then decode on the CPU).',
    relaunch: 'Restart now', relaunchNeeded: 'Restart the app to apply this.', connection: 'Connection', server: 'Server',
    device: 'Device id', forget: 'Disconnect', forgetConfirm: 'Sign this app out of the PC? You will need to pair again (the local PC pairs automatically).',
    port: 'Local server port', about: 'About', version: 'Version {{version}}', secure: 'Session encrypted with Windows (DPAPI)',
    insecure: 'Encryption unavailable: the session is kept in memory only', shortcuts: 'Keyboard shortcuts',
    privacy: 'Runs entirely on your own PC. No cloud inference, no accounts.',
    keys: {
      generate: 'Generate', cancel: 'Cancel the running job / close', screens: 'Switch screen', browse: 'Previous / next in viewer',
      fav: 'Favorite in viewer', del: 'Delete in viewer', search: 'Focus gallery search',
    },
  },
  errors: {
    network_error: "Can't reach the studio", timeout: 'The studio took too long to answer', invalid_parameters: 'Some settings are invalid',
    not_found: 'Not found', unauthorized: 'Signed out', device_revoked: 'This app was signed out by the PC',
    invalid_code: 'That pairing code is wrong or has expired', model_not_installed: "That model isn't installed",
    capability_unavailable: 'Not available with the installed models', model_in_use: 'That model is in use by a running job',
    insufficient_disk_space: 'Not enough free disk space', file_too_large: 'That file is too large',
    unsupported_media_type: "That file type isn't supported", rate_limited: 'Too many requests. Wait a moment.',
    local_only: 'Only available on the studio PC itself', provider_unavailable: 'The inference engine is not running',
    not_local: 'Only available for the studio on this PC', not_a_studio_folder: 'That folder is not a Local AI Studio install',
    invalid_ipc: 'The app rejected that request', unknown: 'Something went wrong',
  },
};

type Shape<T> = { [K in keyof T]: T[K] extends string ? string : Shape<T[K]> };

export const ar: Shape<typeof en> = {
  common: {
    cancel: 'إلغاء', retry: 'إعادة المحاولة', delete: 'حذف', save: 'حفظ', close: 'إغلاق', ok: 'حسنًا', loading: 'جارٍ التحميل…',
    refresh: 'تحديث', copy: 'نسخ', copied: 'تم النسخ', none: 'بدون', remove: 'إزالة', on: 'تشغيل', off: 'إيقاف',
    selected: 'تم تحديد {{count}}', clear: 'مسح', confirm: 'تأكيد', back: 'رجوع',
  },
  nav: {
    create: 'إنشاء', gallery: 'المعرض', queue: 'الطابور', models: 'النماذج', devices: 'الأجهزة', server: 'الخادم',
    settings: 'الإعدادات',
  },
  conn: {
    connected: 'متصل', connecting: 'جارٍ الاتصال…', disconnected: 'غير متصل', unpaired: 'غير مقترن',
    error: 'مشكلة في الاتصال', local: 'هذا الحاسوب', remote: 'حاسوب آخر',
    title: 'اتصل باستوديو الذكاء الاصطناعي', subtitle: 'يعمل Local AI Studio على حاسوب ببطاقة NVIDIA. لا شيء يغادر شبكتك.',
    useLocal: 'استخدم الاستوديو على هذا الحاسوب', useLocalHint: 'يسجّل الدخول تلقائيًا عبر سرّ لا يقرؤه إلا حساب Windows الخاص بك.',
    remoteTitle: 'الاتصال بحاسوب آخر', address: 'عنوان الحاسوب', addressHint: 'http://192.168.1.20:8420',
    code: 'رمز الاقتران', codeHint: 'ABCD-2345', pair: 'اتصال', pairing: 'جارٍ الاتصال…',
    codeHelp: 'على ذلك الحاسوب: افتح الأجهزة ← اقتران جهاز في تطبيق سطح المكتب، أو شغّل ‎.\\scripts\\pair.ps1‎.',
    badAddress: 'أدخل عنوانًا مثل http://192.168.1.20:8420', badCode: 'أدخل الرمز المكوّن من 8 خانات',
    serverStopped: 'خادم الاستوديو على هذا الحاسوب لا يعمل.', startServer: 'تشغيل الخادم',
    notFound: 'تعذّر العثور على مجلد Local AI Studio على هذا الحاسوب.', chooseFolder: 'اختر المجلد…',
  },
  backend: {
    not_found: 'لم يُحدَّد المجلد', stopped: 'متوقف', starting: 'جارٍ التشغيل…', running: 'يعمل', stopping: 'جارٍ الإيقاف…',
    crashed: 'توقف عن الاستجابة', remote: 'بعيد',
  },
  telemetry: {
    title: 'المعالج الرسومي', vram: 'ذاكرة الرسوميات', ram: 'الذاكرة', load: 'الحِمل', temp: 'الحرارة', power: 'الطاقة',
    queue: 'الطابور', queueState: '{{running}} قيد التشغيل · {{queued}} في الانتظار', paused: 'متوقف مؤقتًا', worker: 'العامل',
    offline: 'غير متصل', tight: 'ذاكرة الرسوميات شبه ممتلئة. أُوقفت معاينات الفيديو حتى لا ينافس التطبيق عملية التوليد.',
    tightAction: 'إيقاف تسريع العتاد',
  },
  create: {
    image: 'صورة', video: 'فيديو', model: 'النموذج', prompt: 'الوصف', promptImage: 'صف الصورة…',
    promptVideo: 'صف ما يتحرك وكيف…', promptOptional: 'اختياري: صف التغيير…',
    negative: 'تجنّب', negativeHint: 'أشياء لا تريدها', input: 'صورة البداية',
    drop: 'أفلت صورة هنا، أو', browse: 'اختر ملفًا', fromGallery: 'أو اسحب واحدة من المعرض',
    removeImage: 'إزالة الصورة', uploading: 'جارٍ الرفع…', aspect: 'نسبة الأبعاد', matchImage: 'مطابقة الصورة',
    quality: 'الجودة', duration: 'المدة', resolution: 'الدقة', motion: 'حركة الكاميرا',
    motionHint: 'تُضاف إلى الوصف كإرشاد. النماذج المثبتة لا تملك تحكمًا مخصصًا بالكاميرا.',
    count: 'الصور', seed: 'البذرة', random: 'عشوائي', fixed: 'ثابت', advanced: 'متقدم', steps: 'الخطوات',
    cfg: 'التوجيه', denoise: 'قوة التغيير', generate: 'توليد', submitting: 'جارٍ الإرسال…',
    shortcut: 'Ctrl+Enter', noModels: 'لا توجد نماذج {{kind}} مثبتة بعد.', openModels: 'فتح النماذج',
    needsImage: 'يحتاج هذا النموذج إلى صورة بداية.', textToVideo: 'بدون صورة: يبدأ الفيديو من وصفك.',
    imageToImage: 'مع صورة: يعيد تخيّلها حسب وصفك.',
    framesInfo: '{{frames}} إطار · {{seconds}} ث · {{fps}} إطار/ث', sizeInfo: '{{width}} × {{height}}',
    aboveNative: 'أعلى من الأصلية', tooLong: 'أطول مما يدعمه النموذج', fixErrors: 'راجع الإعدادات المميّزة',
    queued: 'أُضيف إلى الطابور', live: 'مباشر', noJob: 'يظهر التوليد هنا', noJobHint: 'تظهر المعاينات أثناء المعالجة. Esc للإلغاء.',
    unsupportedFile: 'استخدم صورة PNG أو JPEG أو WebP بحجم 40 ميغابايت كحد أقصى.',
    mask: 'تحرير القناع (الملء الداخلي/الخارجي) يحتاج نموذج ملء غير مثبت. «إعادة التخيل» تستخدم صورة إلى صورة بدلًا منه.',
    errors: {
      required: 'مطلوب', too_small: 'منخفض جدًا', too_large: 'مرتفع جدًا', not_multiple: 'استخدم قيمة مدعومة',
      frames_rule: 'طول غير مدعوم', not_an_integer: 'أعداد صحيحة فقط', not_a_number: 'أدخل رقمًا',
      invalid_seed: 'يجب أن تكون البذرة عددًا صحيحًا ≥ 0', too_long: 'طويل جدًا (4000 حرف كحد أقصى)',
      unsupported: 'غير مدعوم في هذا النموذج',
    },
    presets: { draft: 'مسودة', balanced: 'متوازن', high: 'عالية', ultra: 'فائقة' },
    moves: {
      static: 'ثابتة', zoom_in: 'تقريب', zoom_out: 'تبعيد', pan_left: 'تحريك يسارًا', pan_right: 'تحريك يمينًا',
      tilt_up: 'إمالة للأعلى', tilt_down: 'إمالة للأسفل', orbit: 'دوران', dolly_in: 'اقتراب', dolly_out: 'ابتعاد',
      handheld: 'محمولة باليد', slow_motion: 'حركة بطيئة', tracking: 'تتبّع',
    },
  },
  job: {
    stages: {
      queued: 'في الانتظار', preparing: 'تجهيز', loading_model: 'تحميل النموذج', encoding: 'قراءة الوصف',
      generating: 'جارٍ التوليد', decoding: 'فك الترميز', post_processing: 'إنهاء', saving: 'حفظ',
      completed: 'تم', failed: 'فشل', cancelled: 'أُلغي', interrupted: 'انقطع',
    },
    step: 'الخطوة {{step}} من {{total}}', pass: 'المرحلة {{index}}/{{count}}', remaining: '≈ {{time}} متبقية للمعالجة',
    position: 'رقم {{position}} في الطابور', cancel: 'إلغاء', retry: 'إعادة المحاولة', reuse: 'استخدم هذه الإعدادات',
    open: 'فتح النتيجة', cancelConfirm: 'إيقاف هذا التوليد؟', stop: 'إيقاف التوليد',
    paused: 'الطابور متوقف مؤقتًا', pausedHint: 'لن يبدأ أي شيء حتى تستأنف الطابور.', resume: 'استئناف الطابور',
    errors: {
      out_of_memory: 'نفدت ذاكرة المعالج الرسومي. جرّب جودة أقل أو مدة أقصر، أو أغلق تطبيقات الرسوميات الأخرى.',
      gpu_stalled: 'توقف المعالج الرسومي عن التقدّم، غالبًا لأن تطبيقًا آخر أخذ ذاكرته.',
      provider_unavailable: 'محرك الاستدلال لم يكن متاحًا. يعيد التشغيل تلقائيًا؛ حاول بعد لحظة.',
      interrupted: 'أُعيد تشغيل الحاسوب أثناء تنفيذ هذه المهمة.', unknown: 'حدث خطأ على الحاسوب.',
    },
    filters: { all: 'الكل', active: 'نشطة', completed: 'منتهية', failed: 'فاشلة' },
    empty: 'لا توجد عمليات توليد بعد', active: 'نشطة', history: 'السجل',
  },
  gallery: {
    all: 'الكل', images: 'صور', videos: 'فيديوهات', favorites: 'المفضلة', uploads: 'المرفوعات', search: 'ابحث في الأوصاف',
    empty: 'لا شيء هنا بعد', emptyHint: 'تظهر إبداعاتك هنا.', compare: 'مقارنة', compareHint: 'حدّد من 2 إلى 4 عناصر',
    slider: 'شريط المقارنة', grid: 'جنبًا إلى جنب', deleteConfirm: 'حذف {{count}} عنصر؟',
    deleteHint: 'تنتقل العناصر إلى مجلد المهملات على الحاسوب.', deleted: 'حُذف {{count}} عنصر', loadMore: 'تحميل المزيد',
    dragHint: 'اسحب أي مربع إلى المستكشف أو تطبيق آخر لنسخ الملف.', openFolder: 'فتح مجلد المخرجات',
  },
  media: {
    prompt: 'الوصف', model: 'النموذج', size: 'الحجم', duration: 'المدة', seed: 'البذرة', created: 'أُنشئ', file: 'الملف',
    saveAs: 'حفظ باسم…', saved: 'تم الحفظ', favorite: 'إضافة للمفضلة', unfavorite: 'إزالة من المفضلة', delete: 'حذف',
    deleteConfirm: 'حذف هذا العنصر؟', animate: 'تحريك', reimagine: 'إعادة تخيّل', regenerate: 'إعادة التوليد',
    copyPrompt: 'نسخ الوصف', keys: '← → للتصفح · F للمفضلة · Esc للإغلاق', play: 'تشغيل الفيديو',
  },
  models: {
    installed: 'مثبتة', available: 'متاحة', resident: 'في الذاكرة', default: 'افتراضي', setDefault: 'اجعله افتراضيًا',
    load: 'تحميل الآن', unload: 'إخراج من الذاكرة', download: 'تنزيل', downloadTitle: 'تنزيل {{name}}؟',
    downloadBody: 'سيُنزَّل {{size}} إلى هذا الحاسوب من Hugging Face. الترخيص: {{license}}.',
    downloading: 'جارٍ التنزيل', queuedDl: 'في الانتظار', paused: 'متوقف مؤقتًا', pause: 'إيقاف مؤقت', resume: 'استئناف',
    cancelDl: 'إلغاء التنزيل', remove: 'حذف الملفات', removeConfirm: 'حذف {{name}} من هذا الحاسوب؟ يمكنك تنزيله لاحقًا.',
    failed: 'فشل التنزيل', image: 'نماذج الصور', video: 'نماذج الفيديو', storage: 'التخزين',
    free: '{{free}} غيغابايت متاحة من {{total}}', license: 'الترخيص', loadQueued: 'أُضيف التحميل إلى الطابور', unloaded: 'حُرّرت ذاكرة النموذج',
    tasks: { text_to_image: 'نص إلى صورة', image_to_image: 'صورة إلى صورة', image_to_video: 'صورة إلى فيديو', text_to_video: 'نص إلى فيديو' },
  },
  devices: {
    pairTitle: 'اقتران جهاز', pairHint: 'امسح هذا الرمز بتطبيق Local AI Studio على هاتفك أو اكتب الرمز. للاستخدام مرة واحدة.',
    newCode: 'إنشاء رمز اقتران', expires: 'ينتهي خلال {{time}}', expired: 'انتهت صلاحيته', addresses: 'العناوين',
    localOnly: 'لا يمكن إنشاء رموز الاقتران إلا على حاسوب الاستوديو نفسه.', list: 'الأجهزة المقترنة', thisDevice: 'هذا التطبيق',
    revoke: 'تسجيل الخروج', revokeConfirm: 'تسجيل خروج {{name}} من هذا الحاسوب؟ سيحتاج رمزًا جديدًا لإعادة الاتصال.',
    revoked: 'تم تسجيل الخروج', lastSeen: 'آخر ظهور {{time}}',
  },
  server: {
    process: 'خادم الاستوديو', folder: 'المجلد', start: 'تشغيل', stop: 'إيقاف', restart: 'إعادة تشغيل', openLogs: 'فتح مجلد السجلات',
    chooseFolder: 'اختر المجلد…', remoteNote: 'متصل بحاسوب آخر. شغّله وأوقفه من ذلك الحاسوب.',
    queue: 'الطابور', pause: 'إيقاف الطابور مؤقتًا', resume: 'استئناف الطابور', unload: 'تحرير ذاكرة الرسوميات الآن',
    unloadRequested: 'ستُحرَّر ذاكرة الرسوميات', idleUnload: 'تحرير ذاكرة الرسوميات عند الخمول', never: 'أبدًا',
    minutes: '{{count}} دقيقة', engine: 'محرك الاستدلال', worker: 'العامل', up: 'يعمل', down: 'لا يعمل',
    restarts: '{{count}} إعادة تشغيل', logs: 'السجلات', logSources: { worker: 'العامل', gateway: 'البوابة', comfyui: 'محرك الاستدلال' },
    noLogs: 'لا توجد أسطر بعد.', stopConfirm: 'إيقاف خادم الاستوديو؟ تنقطع المهام الجارية وتُسجَّل كفاشلة.',
  },
  settings: {
    appearance: 'المظهر', theme: 'السمة', system: 'النظام', dark: 'داكن', light: 'فاتح', language: 'اللغة',
    english: 'English', arabic: 'العربية', behaviour: 'السلوك', notifications: 'إشعار عند انتهاء التوليد',
    startOnLaunch: 'تشغيل خادم الاستوديو عند فتح التطبيق', closeToTray: 'البقاء في شريط المهام عند إغلاق النافذة',
    gpu: 'المعالج الرسومي', hwAccel: 'تسريع العتاد',
    hwAccelHint: 'يستخدم Chromium جزءًا من ذاكرة الرسوميات لرسم النافذة وفك ترميز الفيديو. أوقفه لترك كل الذاكرة للتوليد (يُفك ترميز الفيديو عندها على المعالج).',
    relaunch: 'إعادة التشغيل الآن', relaunchNeeded: 'أعد تشغيل التطبيق لتطبيق هذا.', connection: 'الاتصال', server: 'الخادم',
    device: 'معرّف الجهاز', forget: 'قطع الاتصال', forgetConfirm: 'تسجيل خروج هذا التطبيق من الحاسوب؟ ستحتاج إلى الاقتران مجددًا (الحاسوب المحلي يقترن تلقائيًا).',
    port: 'منفذ الخادم المحلي', about: 'حول', version: 'الإصدار {{version}}', secure: 'الجلسة مشفّرة بواسطة Windows ‏(DPAPI)',
    insecure: 'التشفير غير متاح: تُحفظ الجلسة في الذاكرة فقط', shortcuts: 'اختصارات لوحة المفاتيح',
    privacy: 'يعمل بالكامل على حاسوبك. لا استدلال سحابي ولا حسابات.',
    keys: {
      generate: 'توليد', cancel: 'إلغاء المهمة الجارية / إغلاق', screens: 'تبديل الشاشة', browse: 'السابق / التالي في العارض',
      fav: 'المفضلة في العارض', del: 'الحذف في العارض', search: 'التركيز على بحث المعرض',
    },
  },
  errors: {
    network_error: 'تعذّر الوصول إلى الاستوديو', timeout: 'تأخر الاستوديو في الرد', invalid_parameters: 'بعض الإعدادات غير صالحة',
    not_found: 'غير موجود', unauthorized: 'تم تسجيل الخروج', device_revoked: 'سجّل الحاسوب خروج هذا التطبيق',
    invalid_code: 'رمز الاقتران خاطئ أو منتهي الصلاحية', model_not_installed: 'هذا النموذج غير مثبت',
    capability_unavailable: 'غير متاح مع النماذج المثبتة', model_in_use: 'هذا النموذج مستخدم في مهمة جارية',
    insufficient_disk_space: 'لا توجد مساحة كافية على القرص', file_too_large: 'الملف كبير جدًا',
    unsupported_media_type: 'نوع الملف غير مدعوم', rate_limited: 'طلبات كثيرة. انتظر لحظة.',
    local_only: 'متاح فقط على حاسوب الاستوديو نفسه', provider_unavailable: 'محرك الاستدلال لا يعمل',
    not_local: 'متاح فقط للاستوديو على هذا الحاسوب', not_a_studio_folder: 'هذا المجلد ليس تثبيتًا لـ Local AI Studio',
    invalid_ipc: 'رفض التطبيق هذا الطلب', unknown: 'حدث خطأ ما',
  },
};

export type Lang = 'en' | 'ar';

export function applyDirection(lang: Lang): void {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
}

export function setupI18n(lang: Lang): typeof i18n {
  void i18n.use(initReactI18next).init({
    resources: { en: { translation: en }, ar: { translation: ar } },
    lng: lang, fallbackLng: 'en', interpolation: { escapeValue: false }, returnNull: false,
  });
  applyDirection(lang);
  return i18n;
}

export async function changeLanguage(lang: Lang): Promise<void> {
  await i18n.changeLanguage(lang);
  applyDirection(lang); // the DOM flips immediately, no restart needed (unlike React Native)
}

/** Human text for a StudioError/IpcError code. */
export function errorText(e: unknown): string {
  const code = typeof e === 'object' && e && 'code' in e ? String((e as { code: unknown }).code) : 'unknown';
  const key = `errors.${code}`;
  if (i18n.exists(key)) return i18n.t(key);
  const msg = typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : '';
  return msg || i18n.t('errors.unknown');
}
