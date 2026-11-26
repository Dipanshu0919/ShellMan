import json
from datetime import datetime, timezone
from flask import Blueprint, request, jsonify, Response
from routes.auth_helpers import login_required
from services.audit import audit
from models import db
from models.action import CustomAction
from models.server import Server
from services.action_service import ActionExecutionService
from services import ssh_keys
from services.ssh_manager import ssh_manager
from services.sftp import SFTPService

actions_bp = Blueprint('actions', __name__, url_prefix='/api/actions')


XFER_KEY = '~/.ssh/shellman_xfer'


def _dest_from(data):
    """Destination info for {{dest_*}} placeholders, from the server the user picked when running the action."""
    d = data.get('dest') or {}
    if not d.get('server_id'):
        return None
    dst = Server.query.get(int(d['server_id']))
    if not dst:
        raise ValueError('Destination server not found')
    folder = (d.get('dir') or '~').strip() or '~'
    if folder == '~' or folder.startswith('~/'):
        home = SFTPService._home_of(dst).rstrip('/')
        folder = home + folder[1:]
    return {'host': dst.host, 'port': dst.port, 'user': dst.username, 'dir': folder, 'name': dst.name}


@actions_bp.route('/link-server', methods=['POST'])
@login_required
def link_server():
    """One-time trust: a key on the source server is allowed to log in to the destination, so a script run on the
    source can send straight to the destination. No password or private key of the destination is ever sent out."""
    data = request.get_json() or {}
    src = Server.query.get(int(data.get('source_id') or 0))
    dst = Server.query.get(int(data.get('dest_id') or 0))
    if not src or not dst:
        return jsonify({'success': False, 'error': 'Pick a valid source and destination server'}), 400
    if src.id == dst.id:
        return jsonify({'success': False, 'error': 'Source and destination are the same server'}), 400
    for sv in (src, dst):
        if (getattr(sv, 'kind', None) or 'ssh') != 'ssh':
            return jsonify({'success': False, 'error': f'"{sv.name}" is not a plain SSH server. Direct transfer needs plain SSH on both.'}), 400
    try:
        code, out, err = ssh_manager.execute(src, f"[ -f {XFER_KEY}.pub ] && [ -f {XFER_KEY} ] && cat {XFER_KEY}.pub", timeout=30)
        pub = out.strip() if code == 0 else ''
        if not pub:
            import base64, shlex
            priv, pub = ssh_keys.generate('ed25519')
            b64 = base64.b64encode(priv.encode()).decode()
            code, _, err = ssh_manager.execute(src, (
                "umask 077; mkdir -p ~/.ssh && chmod 700 ~/.ssh && "
                f"echo {b64} | base64 -d > {XFER_KEY} && chmod 600 {XFER_KEY} && "
                f"echo {shlex.quote(pub)} > {XFER_KEY}.pub"), timeout=30)
            if code != 0:
                return jsonify({'success': False, 'error': f'Could not write the key on {src.name}: {err.strip()[:200]}'}), 500
        import shlex
        blob = pub.split()[1]
        code, _, err = ssh_manager.execute(dst, (
            "umask 077; mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && "
            f"(grep -qF {shlex.quote(blob)} ~/.ssh/authorized_keys || echo {shlex.quote(pub)} >> ~/.ssh/authorized_keys)"), timeout=30)
        if code != 0:
            return jsonify({'success': False, 'error': f'Could not authorise the key on {dst.name}: {err.strip()[:200]}'}), 500
        test = (f"ssh -i {XFER_KEY} -p {int(dst.port)} -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new "
                f"-o ConnectTimeout=15 {shlex.quote(dst.username)}@{shlex.quote(dst.host)} echo linked")
        code, out, err = ssh_manager.execute(src, test, timeout=40)
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500
    ok = code == 0 and 'linked' in out
    audit('action.link', target=f"{src.name} -> {dst.name}", ok=ok)
    if not ok:
        return jsonify({'success': False, 'error': f'{src.name} cannot reach {dst.name} directly: {(err or out).strip()[:200] or "no route / port blocked"}'}), 502
    return jsonify({'success': True})


@actions_bp.route('', methods=['GET'])
@login_required
def list_actions():
    """List available custom and built-in actions with optional selection filtering."""
    server_id = request.args.get('server_id', type=int)
    target_type = request.args.get('target_type')  # 'files', 'folders', 'both', 'multiple'
    ext = (request.args.get('extension') or '').lower().lstrip('.')

    query = CustomAction.query

    # Filter by server scope: actions with server_id NULL apply to all servers
    if server_id:
        query = query.filter((CustomAction.server_id == None) | (CustomAction.server_id == server_id))

    actions = query.order_by(CustomAction.is_builtin.desc(), CustomAction.id.asc()).all()
    results = []

    for a in actions:
        # Check target_type compatibility
        if target_type:
            if a.target_type != 'both':
                if target_type == 'multiple' and a.target_type != 'multiple':
                    continue
                if target_type == 'files' and a.target_type not in ('files', 'both'):
                    continue
                if target_type == 'folders' and a.target_type not in ('folders', 'both'):
                    continue

        # Check file extension filter if configured on action
        if a.file_extensions and ext:
            allowed = [e.strip().lower() for e in a.file_extensions.split(',') if e.strip()]
            if allowed and ext not in allowed:
                continue

        results.append(a.to_dict())

    return jsonify({'success': True, 'actions': results})


@actions_bp.route('', methods=['POST'])
@login_required
def create_action():
    """Create a new custom action."""
    data = request.get_json() or {}
    name = (data.get('name') or '').strip()
    command = (data.get('command') or '').strip()

    if not name:
        return jsonify({'success': False, 'error': 'Action name is required'}), 400
    if not command:
        return jsonify({'success': False, 'error': 'Command is required'}), 400

    target_type = data.get('target_type', 'both')
    if target_type not in ('files', 'folders', 'both', 'multiple'):
        target_type = 'both'

    output_target = data.get('output_target', 'panel')
    if output_target not in ('panel', 'terminal'):
        output_target = 'panel'

    action = CustomAction(
        name=name,
        description=(data.get('description') or '').strip(),
        icon=data.get('icon') or 'terminal',
        command=command,
        target_type=target_type,
        file_extensions=(data.get('file_extensions') or '').strip(),
        server_id=data.get('server_id') or None,
        output_target=output_target,
        require_confirm=bool(data.get('require_confirm', True)),
        timeout=max(5, min(int(data.get('timeout', 30)), 180)),
        is_builtin=False
    )

    db.session.add(action)
    db.session.commit()

    return jsonify({'success': True, 'action': action.to_dict()}), 201


@actions_bp.route('/<int:action_id>', methods=['PUT'])
@login_required
def update_action(action_id):
    """Update an existing custom action."""
    action = CustomAction.query.get_or_404(action_id)
    data = request.get_json() or {}

    if 'name' in data:
        name = data['name'].strip()
        if not name:
            return jsonify({'success': False, 'error': 'Name cannot be empty'}), 400
        action.name = name

    if 'command' in data:
        cmd = data['command'].strip()
        if not cmd:
            return jsonify({'success': False, 'error': 'Command cannot be empty'}), 400
        action.command = cmd

    if 'description' in data:
        action.description = data['description'].strip()
    if 'icon' in data:
        action.icon = data['icon']
    if 'target_type' in data and data['target_type'] in ('files', 'folders', 'both', 'multiple'):
        action.target_type = data['target_type']
    if 'file_extensions' in data:
        action.file_extensions = data['file_extensions'].strip()
    if 'server_id' in data:
        action.server_id = data['server_id'] or None
    if 'output_target' in data and data['output_target'] in ('panel', 'terminal'):
        action.output_target = data['output_target']
    if 'require_confirm' in data:
        action.require_confirm = bool(data['require_confirm'])
    if 'timeout' in data:
        action.timeout = max(5, min(int(data['timeout']), 180))

    db.session.commit()
    return jsonify({'success': True, 'action': action.to_dict()})


@actions_bp.route('/<int:action_id>', methods=['DELETE'])
@login_required
def delete_action(action_id):
    """Delete a custom action."""
    action = CustomAction.query.get_or_404(action_id)
    db.session.delete(action)
    db.session.commit()
    return jsonify({'success': True, 'message': 'Action deleted successfully'})


@actions_bp.route('/<int:action_id>/preview', methods=['POST'])
@login_required
def preview_action(action_id):
    """Resolve action variables and return preview before execution."""
    action = CustomAction.query.get_or_404(action_id)
    data = request.get_json() or {}
    server_id = data.get('server_id')

    server = Server.query.get(server_id) if server_id else None
    if not server:
        return jsonify({'success': False, 'error': 'Valid target server is required'}), 400

    try:
        resolved = ActionExecutionService.resolve_variables(
            template=action.command,
            server=server,
            selected_path=data.get('selected_path', ''),
            selected_paths=data.get('selected_paths', []),
            current_dir=data.get('current_dir', '/'),
            dest=_dest_from(data)
        )
    except ValueError as e:
        return jsonify({'success': False, 'error': str(e)}), 400

    return jsonify({
        'success': True,
        'action': action.to_dict(),
        'preview': resolved
    })


@actions_bp.route('/<int:action_id>/execute', methods=['POST'])
@login_required
def execute_action(action_id):
    """Execute custom action safely on the target host."""
    action = CustomAction.query.get_or_404(action_id)
    data = request.get_json() or {}
    server_id = data.get('server_id')

    server = Server.query.get(server_id) if server_id else None
    if not server:
        return jsonify({'success': False, 'error': 'Valid target server is required'}), 400

    try:
        result = ActionExecutionService.execute_action(
            server=server,
            action=action,
            selected_path=data.get('selected_path', ''),
            selected_paths=data.get('selected_paths', []),
            current_dir=data.get('current_dir', '/'),
            dest=_dest_from(data)
        )
    except ValueError as e:
        return jsonify({'success': False, 'error': str(e)}), 400

    audit('action.run', target=f"{action.name} on {server.name}", detail=str(data.get('selected_path') or data.get('current_dir') or ''), ok=bool(result['success']))
    return jsonify({
        'success': result['success'],
        'action_name': action.name,
        'output_target': action.output_target,
        'result': result
    })


@actions_bp.route('/export', methods=['GET'])
@login_required
def export_actions():
    """Export all actions as a reusable JSON file."""
    actions = CustomAction.query.all()
    export_data = {
        'generator': 'ShellMan Custom Actions v1.0',
        'exported_at': datetime.now(timezone.utc).isoformat(),
        'actions': [
            {
                'name': a.name,
                'description': a.description,
                'icon': a.icon,
                'command': a.command,
                'target_type': a.target_type,
                'file_extensions': a.file_extensions,
                'output_target': a.output_target,
                'require_confirm': a.require_confirm,
                'timeout': a.timeout
            }
            for a in actions
        ]
    }
    return Response(
        json.dumps(export_data, indent=2),
        mimetype='application/json',
        headers={'Content-Disposition': 'attachment;filename=shellman-custom-actions.json'}
    )


@actions_bp.route('/import', methods=['POST'])
@login_required
def import_actions():
    """Import actions safely without auto-executing."""
    data = request.get_json() or {}
    action_list = data.get('actions', [])
    if not isinstance(action_list, list) or len(action_list) == 0:
        return jsonify({'success': False, 'error': 'No valid actions found in import payload'}), 400

    imported_count = 0
    for item in action_list:
        name = (item.get('name') or '').strip()
        command = (item.get('command') or '').strip()
        if not name or not command:
            continue

        act = CustomAction(
            name=name,
            description=(item.get('description') or '').strip(),
            icon=item.get('icon') or 'terminal',
            command=command,
            target_type=item.get('target_type') if item.get('target_type') in ('files', 'folders', 'both', 'multiple') else 'both',
            file_extensions=(item.get('file_extensions') or '').strip(),
            output_target=item.get('output_target') if item.get('output_target') in ('panel', 'terminal') else 'panel',
            require_confirm=True,  # Imported actions always require confirmation by default for security
            timeout=max(5, min(int(item.get('timeout', 30)), 180)),
            is_builtin=False
        )
        db.session.add(act)
        imported_count += 1

    db.session.commit()
    return jsonify({'success': True, 'imported_count': imported_count})
