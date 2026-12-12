from backend.core.quality import choose_best_file


def build_duplicate_groups(exact_groups: list[list[str]], signatures: dict,
                           matches: list, files: dict, threshold: float = 0.85) -> list[dict]:
    representative_for: dict[str, str] = {}
    members_for_rep: dict[str, list[str]] = {}
    for group in exact_groups:
        representative = group[0]
        members_for_rep[representative] = sorted(group)
        for file_id in group:
            representative_for[file_id] = representative

    all_representatives = set(signatures) | set(members_for_rep)
    parent = {file_id: file_id for file_id in all_representatives}
    clusters = {file_id: {file_id} for file_id in all_representatives}

    def find(file_id: str) -> str:
        while parent[file_id] != file_id:
            parent[file_id] = parent[parent[file_id]]
            file_id = parent[file_id]
        return file_id

    pair_scores = {
        tuple(sorted((match.left_id, match.right_id))): match.score
        for match in matches
    }
    for match in sorted(
        (item for item in matches if item.score >= threshold),
        key=lambda item: item.score,
        reverse=True,
    ):
        left_root = find(match.left_id)
        right_root = find(match.right_id)
        if left_root == right_root:
            continue
        left_members = clusters[left_root]
        right_members = clusters[right_root]
        cross_scores = [
            pair_scores.get(tuple(sorted((left, right))), 0.0)
            for left in left_members for right in right_members
        ]
        # 平均链接允许变体间存在少量弱边，同时阻断仅靠两条强边连接的链式误并。
        if not cross_scores or sum(cross_scores) / len(cross_scores) < threshold:
            continue
        if len(left_members) < len(right_members):
            left_root, right_root = right_root, left_root
            left_members, right_members = right_members, left_members
        parent[right_root] = left_root
        left_members.update(right_members)
        del clusters[right_root]

    results = []
    for root, cluster in clusters.items():
        exact_only = len(cluster) == 1 and len(members_for_rep.get(root, [])) > 1
        if len(cluster) < 2 and not exact_only:
            continue
        member_ids = []
        for representative in sorted(cluster):
            member_ids.extend(members_for_rep.get(representative, [representative]))
        member_ids = sorted(set(member_ids))
        keep_id = choose_best_file([files[file_id] for file_id in member_ids])
        keep_rep = representative_for.get(keep_id, keep_id)
        layer = "L2" if len(cluster) > 1 else "L1"
        members = []
        for file_id in member_ids:
            own_rep = representative_for.get(file_id, file_id)
            if file_id in representative_for:
                similarity = 1.0
            elif own_rep == keep_rep:
                similarity = 1.0
            else:
                similarity = pair_scores.get(tuple(sorted((own_rep, keep_rep))), 0.0)
            matched_layers = []
            if file_id in representative_for:
                matched_layers.append("L1")
            if layer == "L2":
                matched_layers.append("L2")
            members.append({
                "file_id": file_id,
                "matched_layers": matched_layers,
                "similarity": similarity,
            })
        results.append({
            "representative_id": keep_id,
            "keep_id": keep_id,
            "layer": layer,
            "members": members,
        })
    return sorted(results, key=lambda group: (group["layer"], group["keep_id"]))
