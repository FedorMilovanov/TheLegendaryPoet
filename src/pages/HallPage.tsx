import { HallProductionRuntime } from '../components/hall-v3/HallProductionRuntime';
import { useSeo } from '../hooks/useSeo';

export default function HallPage() {
  useSeo({
    title: 'Зал Поэтов — THE LEGENDARY POET',
    description: 'Первый маршрут по Залу Поэтов ведёт от входа к витринам Пушкина. В браузере доступна прогулка в 3D или описание маршрута.',
    path: '/hall',
  });

  return <div className="hall-page"><HallProductionRuntime /></div>;
}
