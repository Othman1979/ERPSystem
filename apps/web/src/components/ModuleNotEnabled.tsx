import { HomeOutlined, LockOutlined } from '@ant-design/icons';
import { Button, Result } from 'antd';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

export function ModuleNotEnabled() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <Result
      icon={<LockOutlined />}
      title={t('access.moduleTitle')}
      subTitle={t('access.moduleText')}
      extra={
        <Button type="primary" icon={<HomeOutlined />} onClick={() => navigate('/')}>
          {t('access.home')}
        </Button>
      }
      style={{ marginTop: '8vh' }}
    />
  );
}
