"""Associate linear dimensions that share the same physical witness stroke."""
import numpy as np
from compat import KDTree2 as cKDTree


def share_attachments(geometry, pending):
    t = geometry.t
    endpoints = [[],[]]
    for dim, options in pending:
        a,b = map(np.asarray,dim["dimension_line"])
        delta = abs(a-b)
        axis = int(delta[1]>delta[0])
        if delta[1-axis] > max(1.7,.07*t):
            continue
        for i,(p,q) in enumerate(((a,b),(b,a))):
            endpoints[axis].append((dim,i,p,q,options[i]))
    updated = 0
    for axis, entries in enumerate(endpoints):
        cross = 1-axis
        if not entries:
            continue
        tips = np.array([e[2] for e in entries])
        groups = [{i} for i in range(len(entries))]
        across_limit = max(1.7,.087*t)
        pairs = cKDTree(tips[:,axis,None]).query_pairs(across_limit)
        for i,j in sorted(pairs):
            d,_,p,q,rails = entries[i]
            e,_,r,s,other = entries[j]
            if d is e or not (rails or other):
                continue
            depth = abs(p[cross]-r[cross])
            if depth <= across_limit:
                if (q[axis]-p[axis])*(s[axis]-r[axis])>=0:
                    continue
            else:
                if depth>20*t:
                    continue
                bridge = p + np.linspace(.03,.97,32)[:,None]*(r-p)
                if np.mean(geometry.distance_at(bridge)<=max(1.7,.08*t)) < .78:
                    continue
            group = groups[i] | groups[j]
            if np.ptp(tips[list(group),axis]) > across_limit:
                continue
            for k in group:
                groups[k] = group
        seen = set()
        for group in groups:
            if len(group)<2 or id(group) in seen:
                continue
            seen.add(id(group))
            members = [entries[i] for i in sorted(group)]
            proposals = [(dim["targets"][i],p,dim["extensions"][i]) for dim,i,p,_,_ in members
                         if dim["targets"][i]]
            if not proposals:
                continue
            radius = max(2.0,.085*t)
            votes = [sum(np.linalg.norm(a["point"]-b["point"])<=radius for b,_,_ in proposals)
                     for a,_,_ in proposals]
            for dim,i,p,_,rails in members:
                current = dim["targets"][i]
                options = []
                for (target,origin,extension),vote in zip(proposals,votes):
                    point = target["point"]
                    projected_gap = abs(point[axis]-p[axis])
                    if projected_gap > max(2.3,.115*t):
                        continue
                    if current is not None and np.linalg.norm(point-current["point"])<=radius:
                        continue
                    depth = point[cross]-p[cross]
                    if abs(depth)<.20*t or (point[cross]-origin[cross])*depth<=0:
                        continue
                    if rails and all((end[cross]-p[cross])*depth<=0 for _,end in rails):
                        continue
                    known = any(abs(end[cross]-point[cross])<=max(3,.65*t) for _,end in rails)
                    # Follow the ink on the shared perpendicular stroke.
                    # Stop short of the small normal gap at the outline.
                    end = point.copy()
                    end[axis] = p[axis]
                    body = max(0.,1-min(.38*t,abs(depth)*.3)/abs(depth))
                    sample = p + np.linspace(.03,body,36)[:,None]*(end-p)
                    coverage = np.mean(geometry.distance_at(sample)<=max(2.1,.08*t))
                    if coverage < (.63 if known else .81):
                        continue
                    if not known and extension is None:
                        continue
                    if current is not None:
                        current_gap = abs(current["point"][axis]-p[axis])
                        better = projected_gap+max(.8,.04*t)<current_gap
                        if vote<=len(proposals)/2 or not better:
                            continue
                    quality = coverage+.12*vote-.48*projected_gap/t
                    options.append((quality,target,end))
                if options:
                    _,target,end = max(options,key=lambda item:item[0])
                    dim["targets"][i] = dict(target)
                    dim["extensions"][i] = [p,end]
                    updated += 1
    return updated
