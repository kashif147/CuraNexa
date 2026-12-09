/*
 * Mobile GP board (req 04 "Centre board", req 17). Shows each OOH GP's current centre from the duty roster, the next
 * centre, consultations in progress and assigned home visits. A GP can cover several centres but is in one place at a time.
 */
import { useState } from 'react';
import { Badge, Card, Col, Empty, List, Row, Space, Tag, Typography } from 'antd';
import { CarOutlined, EnvironmentOutlined } from '@ant-design/icons';
import { useApp } from '../../app';
import { Denied, useQ } from '../../components';
import { gpBoard, queue } from '../../../domain/services/ooh';
import { hhmm, usePatientName } from '../schedule/common';
import { CaseDrawer } from './QueuesPage';
import { PriorityTag, waitMins } from './common';

export function DispatchPage() {
  const { p } = useApp();
  const board = useQ((t) => gpBoard(t));
  const waiting = useQ((t) => queue(t, 'despatch'));
  const [open, setOpen] = useState<string | null>(null);
  const patientName = usePatientName();
  const now = p.nowIso();
  const site = (id?: string) => (id ? p.db.sites[id]?.name ?? id : '—');
  return (
    <>
      <Typography.Title level={3}>Mobile GP dispatch</Typography.Title>
      <Denied error={board.error ?? waiting.error} />
      <Row gutter={16}>
        <Col xs={24} lg={9}>
          <Card size="small" title={<>Waiting despatch <Badge count={waiting.data?.length ?? 0} showZero /></>}>
            {!waiting.data?.length ? <Empty description="No cases waiting" /> : (
              <List size="small" dataSource={waiting.data} renderItem={(c) => (
                <List.Item onClick={() => setOpen(c.id)} style={{ cursor: 'pointer' }} actions={[<span key="w">{waitMins(now, c)} min</span>]}>
                  <List.Item.Meta title={<Space><PriorityTag p={c.clinicalPriority ?? c.intakePriority} />{c.caseNumber} · {patientName(c.patientId)}</Space>} description={c.presentingComplaint} />
                </List.Item>
              )} />
            )}
          </Card>
        </Col>
        <Col xs={24} lg={15}>
          <Row gutter={[12, 12]}>
            {(board.data ?? []).map((g) => (
              <Col key={g.gpId} xs={24} md={12}>
                <Card size="small" title={g.name} extra={<Tag color={g.status === 'available' ? 'green' : g.status === 'busy' ? 'orange' : 'default'}>{g.status === 'off_duty' ? 'Off duty' : g.status === 'busy' ? 'In consultation' : 'Available'}</Tag>}>
                  <Space direction="vertical" size={4}>
                    <span><EnvironmentOutlined /> Now: {g.currentShift ? `${site(g.currentShift.siteId)} until ${hhmm(g.currentShift.end)}` : 'not on shift'}</span>
                    {g.nextShift && <span><EnvironmentOutlined /> Next: {site(g.nextShift.siteId)} from {hhmm(g.nextShift.start)}</span>}
                    <span>Covers: {g.coverageSiteIds.map((s) => <Tag key={s}>{site(s)}</Tag>)}</span>
                    {g.coverType && <span>Cover type: {g.coverType}</span>}
                    {g.inConsultation && <span>In consultation: case {g.inConsultation}</span>}
                    {g.assigned.map((c) => <a key={c.id} onClick={() => setOpen(c.id)}><CarOutlined /> {c.caseType}: {c.caseNumber} · {patientName(c.patientId)}</a>)}
                  </Space>
                </Card>
              </Col>
            ))}
          </Row>
        </Col>
      </Row>
      {open && <CaseDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
