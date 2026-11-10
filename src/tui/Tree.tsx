import React from 'react';
import { Box, Text } from 'ink';
import type { NodeState } from '../core/enums.js';
const ICONS: Record<NodeState, string> = { idle: '○', running: '▶', 'waiting-upstream': 'Ⅱ', 'waiting-user': '?', done: '✓', failed: '×' };
export function Tree({ rows }: { rows: Array<{ name: string; depth: number; state: NodeState }> }) {
  return <Box flexDirection="column" width="40%" borderStyle="single" paddingX={1}><Text bold>节点树</Text>{rows.map(row => <Text key={row.name}>{'  '.repeat(row.depth)}{ICONS[row.state]} {row.name} [{row.state}]</Text>)}</Box>;
}
