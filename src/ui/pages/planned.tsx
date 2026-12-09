import { Result, Tag } from 'antd';
import { Link } from 'react-router-dom';
import { PLANNED } from '../nav';

/** Honest placeholder: the screen is on the roadmap but has not been built. */
export function PlannedPage({ path }: { path: string }) {
  const p = PLANNED[path];
  return (
    <Result status="info" title="Not built yet" subTitle={<>
      <p>{p.summary}</p>
      <p>Planned in phase <Tag>{p.phase}</Tag> covering {p.reqs.map((r) => <Tag key={r}>{r}</Tag>)}</p>
    </>} extra={<Link to="/home">Back to My work</Link>} />
  );
}
