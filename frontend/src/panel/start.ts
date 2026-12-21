import { mountPanel } from './panel';
import * as explore from './explore';
import * as reader from './reader';
import * as status from './status';
import * as activity from './activity';
import * as updates from './updates';
import * as monitor from './monitor';
import * as occam from './occam';
import * as chats from './chats';
import * as invites from './invites';

mountPanel({ explore, reader, status, activity, updates, monitor, occam, chats, invites });
