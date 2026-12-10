import { useTranslation } from 'react-i18next';

import { useStudio } from '../lib';
import { Button } from '../ui';

export default function More() {
  const { t } = useTranslation();
  const go = useStudio((s) => s.go);
  return <div className="screen">
    <header className="toolbar"><h1>{t('nav.more')}</h1></header>
    <div className="grid-scroll">
      <Button icon="image" onClick={() => go('pixel')}>{t('nav.pixel')}</Button>
    </div>
  </div>;
}
